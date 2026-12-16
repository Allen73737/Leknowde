// Package retrieval implements LeKnowde's hybrid code retrieval: lexical BM25
// scoring over chunked source, vector similarity over stored embeddings, symbol
// name matching and file-path matching, fused with reciprocal-rank fusion (RRF).
// Lexical retrieval and hashed lexical-hash embeddings always work offline.
// When an embedding provider is configured the caller may pass an Embedder;
// chunk vectors produced by that provider are compared with its query vector
// and the result reports which embedding mode actually served the search.
package retrieval

import (
	"context"
	"math"
	"sort"
	"strings"
	"unicode"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/store"
)

const VectorDim = 256

// Embedder adapts a provider's embedding endpoint without importing the AI
// client here (which would create an import cycle through analysis). It returns
// the vectors, the model name, the provider mode ("neural" or "lexical"), and
// an error when the provider could not answer.
type Embedder func(ctx context.Context, texts []string) (vectors [][]float64, model, mode string, err error)

type Options struct {
	Limit    int
	Scope    store.PathScopeFilter
	Budget   int
	Embedder Embedder
}

type Budget struct {
	MaxCandidateChunks int `json:"max_candidate_chunks"`
	CandidateChunks    int `json:"candidate_chunks"`
	EvidenceSupplied   int `json:"evidence_supplied"`
	ApproxTokens       int `json:"approx_tokens"`
}

var stopwords = map[string]bool{
	"the": true, "a": true, "an": true, "and": true, "or": true, "of": true, "to": true, "in": true,
	"is": true, "are": true, "was": true, "were": true, "for": true, "on": true, "with": true, "this": true,
	"that": true, "it": true, "as": true, "be": true, "by": true, "at": true, "from": true, "we": true,
	"how": true, "what": true, "where": true, "which": true, "when": true, "does": true, "do": true,
	"i": true, "my": true, "can": true, "you": true, "me": true, "if": true, "will": true, "would": true,
	"code": true, "file": true, "files": true, "function": true,
}

// Tokenize lowercases, splits camelCase/snake_case and drops stopwords.
func Tokenize(s string) []string {
	var raw []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 0 {
			raw = append(raw, cur.String())
			cur.Reset()
		}
	}
	runes := []rune(s)
	for i, r := range runes {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			if unicode.IsUpper(r) && i > 0 && unicode.IsLower(runes[i-1]) {
				flush()
			}
			cur.WriteRune(unicode.ToLower(r))
		case r == '_' || r == '-' || r == '.' || r == '/' || r == ':' || r == '(' || r == ')' || r == '?' || r == '=' || r == '"' || r == '\'' || unicode.IsSpace(r):
			flush()
		default:
			flush()
		}
	}
	flush()
	out := make([]string, 0, len(raw))
	for _, t := range raw {
		if len(t) < 2 && !(len(t) == 1 && (t == "x" || t == "y")) {
			continue
		}
		if stopwords[t] {
			continue
		}
		out = append(out, t)
	}
	return out
}

func hashToken(t string) (int, float64) {
	var h uint64 = 1469598103934665603
	for i := 0; i < len(t); i++ {
		h ^= uint64(t[i])
		h *= 1099511628211
	}
	sign := 1.0
	if h&1 == 1 {
		sign = -1.0
	}
	return int(h % VectorDim), sign
}

// Embed builds a deterministic hashed term-frequency vector. This is a lexical
// embedding, not a neural one: it is always available, has zero cost, and is
// labelled as such in the API so users are never misled about its nature.
func Embed(text string) []float64 {
	vec := make([]float64, VectorDim)
	tokens := Tokenize(text)
	if len(tokens) == 0 {
		return vec
	}
	tf := map[string]int{}
	for _, t := range tokens {
		tf[t]++
	}
	for t, count := range tf {
		idx, sign := hashToken(t)
		weight := 1 + math.Log(float64(count))
		vec[idx] += sign * weight
		// Sub-token n-gram signal helps with partial identifiers.
		if len(t) > 5 {
			for i := 0; i+4 <= len(t); i++ {
				idx2, sign2 := hashToken(t[i : i+4])
				vec[idx2] += sign2 * 0.15
			}
		}
	}
	var norm float64
	for _, v := range vec {
		norm += v * v
	}
	norm = math.Sqrt(norm)
	if norm > 0 {
		for i := range vec {
			vec[i] /= norm
		}
	}
	return vec
}

func Cosine(a, b []float64) float64 {
	n := len(a)
	if len(b) < n {
		n = len(b)
	}
	var dot, na, nb float64
	for i := 0; i < n; i++ {
		dot += a[i] * b[i]
		na += a[i] * a[i]
		nb += b[i] * b[i]
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return dot / (math.Sqrt(na) * math.Sqrt(nb))
}

type Result struct {
	Query           string            `json:"query"`
	Terms           []string          `json:"terms"`
	Evidence        []models.Evidence `json:"evidence"`
	Files           []string          `json:"files"`
	Symbols         []models.Symbol   `json:"symbols"`
	Candidates      int               `json:"candidates"`
	VectorModel     string            `json:"vector_model"`
	Strategy        string            `json:"strategy"`
	EmbeddingMode   string            `json:"embedding_mode"`
	EmbeddingNotice string            `json:"embedding_notice,omitempty"`
	Fusion          string            `json:"fusion"`
	Budget          Budget            `json:"budget"`
}

const rrfK = 60.0

// Search runs hybrid retrieval with default options and returns ranked,
// source-backed evidence.
func Search(ctx context.Context, st *store.Store, repoID, branch, query string, limit int) (Result, error) {
	return SearchWithOptions(ctx, st, repoID, branch, query, Options{Limit: limit})
}

// SearchWithOptions runs hybrid retrieval with scope, budget and embedding
// inject.
func SearchWithOptions(ctx context.Context, st *store.Store, repoID, branch, query string, opts Options) (Result, error) {
	if opts.Limit <= 0 {
		opts.Limit = 10
	}
	if opts.Limit > 24 {
		opts.Limit = 24
	}
	budget := opts.Budget
	if budget <= 0 {
		budget = 900
	}
	if budget > 4000 {
		budget = 4000
	}

	res := Result{
		Query: query, Evidence: []models.Evidence{}, Files: []string{}, Symbols: []models.Symbol{},
		VectorModel: "lexical-hash-v1", EmbeddingMode: "lexical", Fusion: "rrf",
	}
	terms := Tokenize(query)
	if len(terms) > 8 {
		terms = terms[:8]
	}
	res.Terms = terms
	if terms == nil {
		res.Terms = []string{}
	}

	// Symbol and file-path matches are high-precision signals, scoped to the
	// same files as retrieval.
	symbols, err := st.SearchSymbols(ctx, repoID, terms, 12, opts.Scope)
	if err != nil {
		return res, err
	}
	res.Symbols = symbols

	chunks, err := st.CandidateChunks(ctx, repoID, terms, budget, opts.Scope)
	if err != nil {
		return res, err
	}

	// Query vectors. The hashed lexical vector is always computed. When an
	// embedder is supplied and succeeds, gather chunk candidates across the
	// scope so semantic matches without literal term overlap can be scored.
	var neuralQuery []float64
	neuralModel := ""
	if opts.Embedder != nil && len(terms) > 0 {
		vectors, model, mode, embedErr := opts.Embedder(ctx, []string{query})
		switch {
		case embedErr != nil:
			res.EmbeddingNotice = "Neural query embedding unavailable; using lexical-hash vectors. " + embedErr.Error()
		case len(vectors) == 0:
			res.EmbeddingNotice = "Embedding provider returned no vector; using lexical-hash vectors."
		case strings.EqualFold(mode, "neural") && len(vectors[0]) > 0:
			neuralQuery = vectors[0]
			neuralModel = model
			all, cerr := st.CandidateChunks(ctx, repoID, nil, budget, opts.Scope)
			if cerr == nil && len(all) > 0 {
				chunks = mergeChunks(chunks, all)
				if len(chunks) > budget {
					chunks = chunks[:budget]
				}
			}
		}
	}

	hashedQuery := Embed(query)
	chunkModes := make(map[string]bool)
	vectorModelSeen := map[string]bool{}

	type scored struct {
		chunk   models.Embedding
		lexical float64
		vector  float64
		lexRank int
		vecRank int
		total   float64
		mode    string
	}
	items := make([]scored, len(chunks))
	df := map[string]int{}
	docTokens := make([][]string, len(chunks))
	for i, c := range chunks {
		toks := Tokenize(c.Content)
		docTokens[i] = toks
		seen := map[string]bool{}
		for _, t := range toks {
			if !seen[t] {
				seen[t] = true
				df[t]++
			}
		}
	}
	N := float64(len(chunks)) + 1
	for i, c := range chunks {
		lexical := 0.0
		lower := strings.ToLower(c.Content)
		for _, term := range terms {
			tf := 0
			for _, t := range docTokens[i] {
				if t == term {
					tf++
				}
			}
			if tf == 0 {
				if strings.Contains(lower, term) {
					tf = 1
				} else {
					continue
				}
			}
			idf := math.Log(1 + (N-float64(df[term])+0.5)/(float64(df[term])+0.5))
			lexical += idf * (float64(tf) * 2.2) / (float64(tf) + 1.2)
		}
		if lexical > 0 && len(terms) > 0 && strings.Contains(strings.ToLower(c.FilePath), terms[0]) {
			lexical += 0.8
		}
		vector := 0.0
		mode := ""
		switch {
		case neuralQuery != nil && c.Model == neuralModel && len(c.Vector) == len(neuralQuery):
			vector = Cosine(neuralQuery, c.Vector)
			mode = "neural"
		case len(c.Vector) == VectorDim:
			vector = Cosine(hashedQuery, c.Vector)
			mode = "lexical"
		}
		if c.Model != "" {
			vectorModelSeen[c.Model] = true
		}
		if mode != "" {
			chunkModes[mode] = true
		}
		items[i] = scored{chunk: c, lexical: lexical, vector: vector, mode: mode}
	}
	// Rank each signal independently, then fuse with RRF: score = 1/(k+rank).
	lexOrder := make([]int, len(items))
	vecOrder := make([]int, len(items))
	for i := range items {
		lexOrder[i] = i
		vecOrder[i] = i
	}
	sort.SliceStable(lexOrder, func(a, b int) bool {
		if items[lexOrder[a]].lexical != items[lexOrder[b]].lexical {
			return items[lexOrder[a]].lexical > items[lexOrder[b]].lexical
		}
		return items[lexOrder[a]].chunk.ID < items[lexOrder[b]].chunk.ID
	})
	sort.SliceStable(vecOrder, func(a, b int) bool {
		if items[vecOrder[a]].vector != items[vecOrder[b]].vector {
			return items[vecOrder[a]].vector > items[vecOrder[b]].vector
		}
		return items[vecOrder[a]].chunk.ID < items[vecOrder[b]].chunk.ID
	})
	lexRank := make([]int, len(items))
	vecRank := make([]int, len(items))
	rankLex := 1
	for _, idx := range lexOrder {
		if items[idx].lexical > 0 {
			lexRank[idx] = rankLex
			rankLex++
		}
	}
	rankVec := 1
	for _, idx := range vecOrder {
		if items[idx].vector > 0 {
			vecRank[idx] = rankVec
			rankVec++
		}
	}
	for i := range items {
		if lexRank[i] > 0 {
			items[i].lexRank = lexRank[i]
			items[i].total += 1.0 / (rrfK + float64(lexRank[i]))
		}
		if vecRank[i] > 0 {
			items[i].vecRank = vecRank[i]
			items[i].total += 1.0 / (rrfK + float64(vecRank[i]))
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].total != items[j].total {
			return items[i].total > items[j].total
		}
		if items[i].lexical != items[j].lexical {
			return items[i].lexical > items[j].lexical
		}
		return items[i].chunk.ID < items[j].chunk.ID
	})

	if neuralQuery != nil && chunkModes["neural"] {
		res.EmbeddingMode = "neural"
		res.VectorModel = neuralModel
	} else {
		res.EmbeddingMode = "lexical"
		res.VectorModel = "lexical-hash-v1"
		if neuralQuery != nil {
			res.EmbeddingNotice = "No chunks were indexed with the neural model (" + neuralModel + "); lexical-hash vectors were used. Re-index to apply neural embeddings."
		}
	}
	if len(chunkModes) == 0 {
		res.Fusion = "none"
	}

	seenFiles := map[string]bool{}
	maxPerFile := 2
	res.Candidates = len(chunks)
	res.Budget = Budget{MaxCandidateChunks: budget, CandidateChunks: len(chunks)}
	for _, sc := range items {
		if len(res.Evidence) >= opts.Limit {
			break
		}
		if sc.total <= 0 {
			continue
		}
		perFile := 0
		for _, e := range res.Evidence {
			if e.FilePath == sc.chunk.FilePath {
				perFile++
			}
		}
		if perFile >= maxPerFile {
			continue
		}
		snippet, startLine := windowSnippet(sc.chunk.Content, terms)
		kind := "vector+lexical"
		if sc.lexRank == 0 {
			kind = "vector"
		}
		if sc.vecRank == 0 {
			kind = "lexical"
		}
		res.Evidence = append(res.Evidence, models.Evidence{
			FilePath:  sc.chunk.FilePath,
			StartLine: startLine,
			EndLine:   startLine + strings.Count(snippet, "\n"),
			Snippet:   snippet,
			Kind:      kind,
			Reason:    reasonFor(terms, sc.lexical, sc.vector, sc.lexRank, sc.vecRank, sc.mode),
		})
		seenFiles[sc.chunk.FilePath] = true
	}

	// Add file-level lexical hits that chunking may have missed.
	if len(res.Evidence) < opts.Limit && len(terms) > 0 && !opts.Scope.NoMatch {
		hits, err := st.SearchFiles(ctx, repoID, branch, query, 6, opts.Scope)
		if err == nil {
			for _, h := range hits {
				if len(res.Evidence) >= opts.Limit {
					break
				}
				if seenFiles[h.Path] {
					continue
				}
				res.Evidence = append(res.Evidence, models.Evidence{
					FilePath:  h.Path,
					StartLine: h.Line,
					EndLine:   h.Line,
					Snippet:   h.Preview,
					Kind:      "keyword",
					Reason:    "contains an exact textual match for the query",
				})
				seenFiles[h.Path] = true
			}
		}
	}

	// Attach symbols so the UI can deep-link to declarations.
	for i := range res.Evidence {
		for _, sy := range symbols {
			if sy.FilePath == res.Evidence[i].FilePath {
				res.Evidence[i].Symbol = sy.QualifiedName
				break
			}
		}
	}
	for _, e := range res.Evidence {
		if !containsString(res.Files, e.FilePath) {
			res.Files = append(res.Files, e.FilePath)
		}
	}
	res.Budget.EvidenceSupplied = len(res.Evidence)
	tokens := 0
	for _, e := range res.Evidence {
		tokens += approxTokens(e.Snippet)
	}
	res.Budget.ApproxTokens = tokens
	if len(res.Evidence) > 0 {
		if res.EmbeddingMode == "neural" {
			res.Strategy = "hybrid:neural-vector+lexical+symbols (rrf)"
		} else {
			res.Strategy = "hybrid:lexical-hash-vector+lexical+symbols (rrf)"
		}
	} else {
		res.Strategy = "no-match"
	}
	return res, nil
}

func mergeChunks(a, b []models.Embedding) []models.Embedding {
	seen := make(map[string]bool, len(a)+len(b))
	out := make([]models.Embedding, 0, len(a)+len(b))
	for _, c := range a {
		if !seen[c.ID] {
			seen[c.ID] = true
			out = append(out, c)
		}
	}
	for _, c := range b {
		if !seen[c.ID] {
			seen[c.ID] = true
			out = append(out, c)
		}
	}
	return out
}

func approxTokens(text string) int {
	// Rough estimator: about four characters per token. This is labelled
	// "approx" in the API because no tokenizer is invoked.
	return (len(text) + 3) / 4
}

func reasonFor(terms []string, lexical, vector float64, lexRank, vecRank int, mode string) string {
	var b strings.Builder
	b.WriteString("ranked by RRF")
	if lexRank > 0 {
		fmtPart(&b, "lexical rank "+itoa(lexRank))
	}
	if vecRank > 0 {
		label := "lexical-hash vector rank "
		if mode == "neural" {
			label = "neural vector rank "
		}
		fmtPart(&b, label+itoa(vecRank))
	}
	if len(terms) > 0 {
		b.WriteString(" (")
		for i, t := range terms {
			if i > 0 {
				b.WriteString(", ")
			}
			if i >= 3 {
				b.WriteString("…")
				break
			}
			b.WriteString(t)
		}
		b.WriteString(")")
	}
	return b.String()
}

func fmtPart(b *strings.Builder, part string) {
	b.WriteString("; ")
	b.WriteString(part)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// windowSnippet centers the excerpt on the first matching line.
func windowSnippet(content string, terms []string) (string, int) {
	lines := strings.Split(content, "\n")
	if len(lines) == 0 {
		return "", 1
	}
	match := -1
	best := 0
	for i, line := range lines {
		lower := strings.ToLower(line)
		hits := 0
		for _, t := range terms {
			if strings.Contains(lower, t) {
				hits++
			}
		}
		if hits > best {
			best = hits
			match = i
		}
	}
	if match == -1 {
		match = 0
	}
	start := match - 3
	if start < 0 {
		start = 0
	}
	end := match + 8
	if end > len(lines) {
		end = len(lines)
	}
	snippet := strings.Join(lines[start:end], "\n")
	if len(snippet) > 2400 {
		snippet = snippet[:2400]
	}
	return snippet, start + 1
}

func containsString(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}
