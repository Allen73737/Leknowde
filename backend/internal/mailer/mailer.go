// Package mailer sends plain-text transactional email over SMTP.
//
// It is deliberately small: one message type, one transport, no templating
// language. Password reset is the only transactional flow that needs email
// today, and a narrow sender is easier to audit than a general mail system.
package mailer

import (
	"crypto/tls"
	"errors"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"strings"
	"time"
)

// Config describes one SMTP relay. Addr empty means outbound email is disabled.
type Config struct {
	Addr     string
	From     string
	Username string
	Password string
	// TLS selects the transport: "auto" (implicit on 465, STARTTLS otherwise),
	// "implicit", "starttls" or "none". "none" exists for trusted local relays
	// and tests; credentials are never sent over an unencrypted link.
	TLS string
}

// Mailer is safe for concurrent use; each Send opens its own connection.
type Mailer struct {
	cfg     Config
	timeout time.Duration
}

// New validates the configuration. A completely empty Addr returns a nil
// Mailer and no error, which callers treat as "email disabled". A partially
// configured relay returns an error so a typo cannot silently drop resets.
func New(cfg Config) (*Mailer, error) {
	cfg.Addr = strings.TrimSpace(cfg.Addr)
	cfg.From = strings.TrimSpace(cfg.From)
	cfg.Username = strings.TrimSpace(cfg.Username)
	cfg.TLS = strings.ToLower(strings.TrimSpace(cfg.TLS))
	if cfg.Addr == "" {
		if cfg.From != "" {
			return nil, errors.New("SMTP_FROM is set but SMTP_ADDR is empty")
		}
		return nil, nil
	}
	if _, _, err := net.SplitHostPort(cfg.Addr); err != nil {
		return nil, fmt.Errorf("SMTP_ADDR must be host:port: %w", err)
	}
	if cfg.From == "" {
		return nil, errors.New("SMTP_FROM is required when SMTP_ADDR is set")
	}
	if strings.ContainsAny(cfg.From, "\r\n") {
		return nil, errors.New("SMTP_FROM must be a single email address")
	}
	parsedFrom, err := mail.ParseAddress(cfg.From)
	if err != nil || parsedFrom.Name != "" || parsedFrom.Address != cfg.From {
		return nil, errors.New("SMTP_FROM must be a bare email address such as noreply@example.com")
	}
	if cfg.TLS == "" {
		cfg.TLS = "auto"
	}
	switch cfg.TLS {
	case "auto", "implicit", "starttls", "none":
	default:
		return nil, errors.New("SMTP_TLS must be auto, implicit, starttls or none")
	}
	if cfg.TLS == "none" && cfg.Username != "" {
		return nil, errors.New("SMTP credentials require TLS")
	}
	return &Mailer{cfg: cfg, timeout: 15 * time.Second}, nil
}

// Enabled reports whether New returned a usable relay.
func (m *Mailer) Enabled() bool { return m != nil }

// Send delivers one plain-text message. The recipient and subject are checked
// for CR/LF so caller-supplied values cannot add headers.
func (m *Mailer) Send(to, subject, text string) error {
	if m == nil {
		return errors.New("outbound email is not configured")
	}
	to = strings.TrimSpace(to)
	if to == "" || strings.ContainsAny(to, "\r\n") || !strings.Contains(to, "@") {
		return errors.New("invalid recipient address")
	}
	if subject == "" || strings.ContainsAny(subject, "\r\n") {
		return errors.New("invalid subject")
	}

	host, _, _ := net.SplitHostPort(m.cfg.Addr)
	conn, err := net.DialTimeout("tcp", m.cfg.Addr, m.timeout)
	if err != nil {
		return fmt.Errorf("connect to %s: %w", m.cfg.Addr, err)
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(m.timeout)); err != nil {
		return err
	}

	mode := m.cfg.TLS
	if mode == "auto" {
		if strings.HasSuffix(m.cfg.Addr, ":465") {
			mode = "implicit"
		} else {
			mode = "starttls"
		}
	}
	tlsConfig := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	if mode == "implicit" {
		secureConn := tls.Client(conn, tlsConfig)
		if err := secureConn.Handshake(); err != nil {
			return fmt.Errorf("TLS handshake: %w", err)
		}
		conn = secureConn
	}

	client, err := smtp.NewClient(conn, host)
	if err != nil {
		return err
	}
	defer client.Close()

	if mode == "starttls" {
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(tlsConfig); err != nil {
				return fmt.Errorf("STARTTLS: %w", err)
			}
		} else {
			// A reset link is a bearer credential. Never fall back to cleartext
			// unless the operator explicitly chose SMTP_TLS=none for a local relay.
			return errors.New("relay does not offer STARTTLS; refusing to send over cleartext")
		}
	}
	if m.cfg.Username != "" {
		if ok, _ := client.Extension("AUTH"); !ok {
			return errors.New("relay does not advertise AUTH")
		}
		if err := client.Auth(smtp.PlainAuth("", m.cfg.Username, m.cfg.Password, host)); err != nil {
			return fmt.Errorf("SMTP auth: %w", err)
		}
	}
	if err := client.Mail(m.cfg.From); err != nil {
		return err
	}
	if err := client.Rcpt(to); err != nil {
		return err
	}
	writer, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := writer.Write(compose(m.cfg.From, to, subject, text)); err != nil {
		writer.Close()
		return err
	}
	if err := writer.Close(); err != nil {
		return err
	}
	return client.Quit()
}

// compose builds a UTF-8, quoted-printable message with CRLF line endings.
func compose(from, to, subject, text string) []byte {
	var body strings.Builder
	body.WriteString("From: " + from + "\r\n")
	body.WriteString("To: " + to + "\r\n")
	body.WriteString("Subject: " + mime.QEncoding.Encode("utf-8", subject) + "\r\n")
	body.WriteString("MIME-Version: 1.0\r\n")
	body.WriteString("Content-Type: text/plain; charset=utf-8\r\n")
	body.WriteString("Content-Transfer-Encoding: quoted-printable\r\n")
	body.WriteString("Auto-Submitted: auto-generated\r\n")
	body.WriteString("\r\n")

	normalized := strings.ReplaceAll(text, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\n", "\r\n")
	encoder := quotedprintable.NewWriter(&body)
	_, _ = encoder.Write([]byte(normalized))
	_ = encoder.Close()
	body.WriteString("\r\n")
	return []byte(body.String())
}
