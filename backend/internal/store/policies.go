package store

import (
	"context"
	"errors"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// ErrPolicyNameTaken is returned when a rename would collide with another
// policy in the same repository. Names are the natural key shown in the UI.
var ErrPolicyNameTaken = errors.New("policy name already exists")

const policyRunKeep = 50

// ListRepositoryPolicies returns saved policies newest first. Config is kept
// as raw JSON and parsed by the caller.
func (s *Store) ListRepositoryPolicies(ctx context.Context, orgID, repoID string) ([]models.RepositoryPolicy, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, organization_id, repository_id, name, description,
		config, created_by, created_at, updated_at
		FROM repository_policies
		WHERE organization_id = ? AND repository_id = ?
		ORDER BY updated_at DESC, name ASC`, orgID, repoID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.RepositoryPolicy{}
	for rows.Next() {
		var p models.RepositoryPolicy
		if err := rows.Scan(&p.ID, &p.OrganizationID, &p.RepositoryID, &p.Name, &p.Description,
			&p.Config, &p.CreatedBy, &p.CreatedAt, &p.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) GetRepositoryPolicy(ctx context.Context, orgID, repoID, policyID string) (models.RepositoryPolicy, error) {
	var p models.RepositoryPolicy
	err := s.DB.QueryRowContext(ctx, `SELECT id, organization_id, repository_id, name, description,
		config, created_by, created_at, updated_at
		FROM repository_policies
		WHERE organization_id = ? AND repository_id = ? AND id = ?`, orgID, repoID, policyID).
		Scan(&p.ID, &p.OrganizationID, &p.RepositoryID, &p.Name, &p.Description,
			&p.Config, &p.CreatedBy, &p.CreatedAt, &p.UpdatedAt)
	if platform.IsNoRows(err) {
		return p, ErrNotFound
	}
	return p, err
}

// SaveRepositoryPolicy inserts a policy or replaces the configuration of the
// policy with the same name. Re-saving keeps the original id and author.
func (s *Store) SaveRepositoryPolicy(ctx context.Context, p models.RepositoryPolicy) (models.RepositoryPolicy, error) {
	now := platform.Now()
	if p.ID == "" {
		p.ID = NewID()
	}
	p.CreatedAt = now
	p.UpdatedAt = now
	_, err := s.DB.ExecContext(ctx, `INSERT INTO repository_policies
		(id, organization_id, repository_id, name, description, config, created_by, created_at, updated_at)
		VALUES (?,?,?,?,?,?,?,?,?)
		ON CONFLICT (repository_id, name) DO UPDATE SET
			description = excluded.description,
			config = excluded.config,
			updated_at = excluded.updated_at`,
		p.ID, p.OrganizationID, p.RepositoryID, p.Name, p.Description, p.Config, p.CreatedBy, p.CreatedAt, p.UpdatedAt)
	if err != nil {
		return p, err
	}
	var id string
	if err := s.DB.QueryRowContext(ctx, `SELECT id FROM repository_policies
		WHERE organization_id = ? AND repository_id = ? AND name = ?`, p.OrganizationID, p.RepositoryID, p.Name).Scan(&id); err != nil {
		return p, err
	}
	return s.GetRepositoryPolicy(ctx, p.OrganizationID, p.RepositoryID, id)
}

// UpdateRepositoryPolicy changes an existing policy by id. Renaming is allowed
// but must stay unique within the repository.
func (s *Store) UpdateRepositoryPolicy(ctx context.Context, p models.RepositoryPolicy) (models.RepositoryPolicy, error) {
	var existingID string
	err := s.DB.QueryRowContext(ctx, `SELECT id FROM repository_policies
		WHERE repository_id = ? AND name = ? AND id <> ?`, p.RepositoryID, p.Name, p.ID).Scan(&existingID)
	if err == nil {
		return p, ErrPolicyNameTaken
	}
	if !platform.IsNoRows(err) {
		return p, err
	}
	p.UpdatedAt = platform.Now()
	result, err := s.DB.ExecContext(ctx, `UPDATE repository_policies
		SET name = ?, description = ?, config = ?, updated_at = ?
		WHERE organization_id = ? AND repository_id = ? AND id = ?`,
		p.Name, p.Description, p.Config, p.UpdatedAt, p.OrganizationID, p.RepositoryID, p.ID)
	if err != nil {
		return p, err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return p, err
	}
	if affected == 0 {
		return p, ErrNotFound
	}
	return s.GetRepositoryPolicy(ctx, p.OrganizationID, p.RepositoryID, p.ID)
}

// DeleteRepositoryPolicy removes a policy and its run history together.
func (s *Store) DeleteRepositoryPolicy(ctx context.Context, orgID, repoID, policyID string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM policy_runs
		WHERE organization_id = ? AND repository_id = ? AND policy_id = ?`, orgID, repoID, policyID); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM repository_policies
		WHERE organization_id = ? AND repository_id = ? AND id = ?`, orgID, repoID, policyID)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

// CreatePolicyRun persists a complete evaluation and prunes the policy's
// oldest runs beyond the retention limit.
func (s *Store) CreatePolicyRun(ctx context.Context, run models.PolicyRun) (models.PolicyRun, error) {
	if run.ID == "" {
		run.ID = NewID()
	}
	run.CreatedAt = platform.Now()
	passed := 0
	if run.Passed {
		passed = 1
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO policy_runs
		(id, organization_id, repository_id, policy_id, branch, commit_sha, verdict, passed,
		 health_score, health_grade, violations, result, created_by, created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		run.ID, run.OrganizationID, run.RepositoryID, run.PolicyID, run.Branch, run.CommitSHA,
		run.Verdict, passed, run.HealthScore, run.HealthGrade, run.Violations, run.Result,
		run.CreatedBy, run.CreatedAt)
	if err != nil {
		return run, err
	}
	s.prunePolicyRuns(ctx, run.OrganizationID, run.RepositoryID, run.PolicyID, policyRunKeep)
	return run, nil
}

func (s *Store) prunePolicyRuns(ctx context.Context, orgID, repoID, policyID string, keep int) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id FROM policy_runs
		WHERE organization_id = ? AND repository_id = ? AND policy_id = ?
		ORDER BY created_at DESC, id DESC`, orgID, repoID, policyID)
	if err != nil {
		return
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	for i, id := range ids {
		if i < keep {
			continue
		}
		_, _ = s.DB.ExecContext(ctx, `DELETE FROM policy_runs WHERE id = ?`, id)
	}
}

// ListPolicyRuns returns run metadata without the stored result document.
func (s *Store) ListPolicyRuns(ctx context.Context, orgID, repoID, policyID string, limit int) ([]models.PolicyRun, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id, organization_id, repository_id, policy_id, branch,
		commit_sha, verdict, passed, health_score, health_grade, violations, created_by, created_at
		FROM policy_runs
		WHERE organization_id = ? AND repository_id = ? AND policy_id = ?
		ORDER BY created_at DESC, id DESC LIMIT ?`, orgID, repoID, policyID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.PolicyRun{}
	for rows.Next() {
		var run models.PolicyRun
		var passed int
		if err := rows.Scan(&run.ID, &run.OrganizationID, &run.RepositoryID, &run.PolicyID, &run.Branch,
			&run.CommitSHA, &run.Verdict, &passed, &run.HealthScore, &run.HealthGrade,
			&run.Violations, &run.CreatedBy, &run.CreatedAt); err != nil {
			return nil, err
		}
		run.Passed = passed == 1
		out = append(out, run)
	}
	return out, rows.Err()
}

// CountPolicyRuns is used by the policy list so the UI can show history depth
// without loading every run.
func (s *Store) CountPolicyRuns(ctx context.Context, orgID, repoID, policyID string) (int, error) {
	var n int
	err := s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM policy_runs
		WHERE organization_id = ? AND repository_id = ? AND policy_id = ?`, orgID, repoID, policyID).Scan(&n)
	return n, err
}

func (s *Store) GetPolicyRun(ctx context.Context, orgID, repoID, runID string) (models.PolicyRun, error) {
	var run models.PolicyRun
	var passed int
	err := s.DB.QueryRowContext(ctx, `SELECT id, organization_id, repository_id, policy_id, branch,
		commit_sha, verdict, passed, health_score, health_grade, violations, result, created_by, created_at
		FROM policy_runs
		WHERE organization_id = ? AND repository_id = ? AND id = ?`, orgID, repoID, runID).
		Scan(&run.ID, &run.OrganizationID, &run.RepositoryID, &run.PolicyID, &run.Branch,
			&run.CommitSHA, &run.Verdict, &passed, &run.HealthScore, &run.HealthGrade,
			&run.Violations, &run.Result, &run.CreatedBy, &run.CreatedAt)
	if platform.IsNoRows(err) {
		return run, ErrNotFound
	}
	run.Passed = passed == 1
	return run, err
}
