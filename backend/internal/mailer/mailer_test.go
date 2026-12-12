package mailer

import (
	"bufio"
	"fmt"
	"io"
	"mime/quotedprintable"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

// smtpSink is a minimal SMTP server for tests. It records one message and
// speaks just enough of the protocol for net/smtp.
type smtpSink struct {
	ln       net.Listener
	mu       sync.Mutex
	messages []sinkMessage
	done     chan struct{}
}

type sinkMessage struct {
	from string
	to   string
	data string
}

func newSink(t *testing.T) *smtpSink {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	s := &smtpSink{ln: ln, done: make(chan struct{})}
	go s.accept()
	t.Cleanup(func() {
		_ = ln.Close()
		<-s.done
	})
	return s
}

func (s *smtpSink) addr() string { return s.ln.Addr().String() }

func (s *smtpSink) accept() {
	defer close(s.done)
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			return
		}
		go s.serve(conn)
	}
}

func (s *smtpSink) next(t *testing.T) sinkMessage {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		if len(s.messages) > 0 {
			msg := s.messages[0]
			s.messages = s.messages[1:]
			s.mu.Unlock()
			return msg
		}
		s.mu.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("no message arrived")
	return sinkMessage{}
}

func (s *smtpSink) serve(conn net.Conn) {
	defer conn.Close()
	reader := bufio.NewReader(conn)
	write := func(line string) { _, _ = fmt.Fprintf(conn, "%s\r\n", line) }
	write("220 test ESMTP ready")

	var msg sinkMessage
	inData := false
	var data strings.Builder
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return
		}
		if inData {
			if line == ".\r\n" {
				inData = false
				msg.data = data.String()
				s.mu.Lock()
				s.messages = append(s.messages, msg)
				s.mu.Unlock()
				data.Reset()
				write("250 message accepted")
				continue
			}
			data.WriteString(line)
			continue
		}
		command := strings.TrimSpace(line)
		upper := strings.ToUpper(command)
		switch {
		case strings.HasPrefix(upper, "EHLO"):
			write("250-test")
			write("250 8BITMIME")
		case strings.HasPrefix(upper, "HELO"):
			write("250 test")
		case strings.HasPrefix(upper, "MAIL FROM:"):
			msg.from = strings.TrimSpace(command[len("MAIL FROM:"):])
			write("250 sender ok")
		case strings.HasPrefix(upper, "RCPT TO:"):
			msg.to = command[len("RCPT TO:"):]
			write("250 recipient ok")
		case upper == "DATA":
			inData = true
			write("354 send the message")
		case upper == "QUIT":
			write("221 bye")
			return
		default:
			write("250 ok")
		}
	}
}

func TestNewIsDisabledWithoutAddress(t *testing.T) {
	m, err := New(Config{})
	if err != nil || m != nil {
		t.Fatalf("empty config should disable email, got %v, %v", m, err)
	}
}

func TestNewRejectsPartialOrUnsafeConfig(t *testing.T) {
	cases := []Config{
		{From: "noreply@example.test"},
		{Addr: "127.0.0.1:25"},
		{Addr: "127.0.0.1", From: "noreply@example.test"},
		{Addr: "127.0.0.1:25", From: "noreply@example.test", TLS: "none", Username: "user"},
		{Addr: "127.0.0.1:25", From: "noreply@example.test", TLS: "maybe"},
		{Addr: "127.0.0.1:25", From: "not-an-address"},
		{Addr: "127.0.0.1:25", From: "LeKnowde <noreply@example.test>"},
	}
	for i, cfg := range cases {
		if _, err := New(cfg); err == nil {
			t.Errorf("case %d should be rejected: %+v", i, cfg)
		}
	}
}

func TestSendDeliversQuotedPrintableMessage(t *testing.T) {
	sink := newSink(t)
	m, err := New(Config{Addr: sink.addr(), From: "noreply@example.test", TLS: "none"})
	if err != nil {
		t.Fatalf("new: %v", err)
	}
	if !m.Enabled() {
		t.Fatal("mailer should report enabled")
	}
	link := "https://app.example.test/reset-password?token=abc123"
	if err := m.Send("person@example.test", "Reset your password — LeKnowde", "Open "+link+" within 45 minutes.\nIf you did not ask, ignore this message."); err != nil {
		t.Fatalf("send: %v", err)
	}

	msg := sink.next(t)
	if msg.to != "<person@example.test>" {
		t.Fatalf("recipient envelope = %q", msg.to)
	}
	if !strings.Contains(msg.data, "To: person@example.test\r\n") {
		t.Fatalf("missing To header:\n%s", msg.data)
	}
	if !strings.Contains(msg.data, "Subject: =?utf-8?") {
		t.Fatalf("non-ASCII subject should be encoded:\n%s", msg.data)
	}
	body := decodeBody(t, msg.data)
	if !strings.Contains(body, link) {
		t.Fatalf("link missing from body:\n%s", body)
	}
	if !strings.Contains(body, "within 45 minutes") {
		t.Fatalf("body lost its line break structure:\n%s", body)
	}
}

func TestSendRefusesCleartextWithoutStartTLS(t *testing.T) {
	sink := newSink(t)
	m, err := New(Config{Addr: sink.addr(), From: "noreply@example.test", TLS: "starttls"})
	if err != nil {
		t.Fatalf("new: %v", err)
	}
	if err := m.Send("person@example.test", "Subject", "body"); err == nil {
		t.Fatal("a relay without STARTTLS must not receive the message in cleartext")
	}
}

func TestSendRejectsHeaderInjection(t *testing.T) {
	m, err := New(Config{Addr: "127.0.0.1:1", From: "noreply@example.test", TLS: "none"})
	if err != nil {
		t.Fatalf("new: %v", err)
	}
	if err := m.Send("person@example.test\r\nBcc: other@example.test", "Subject", "body"); err == nil {
		t.Fatal("CRLF in recipient should be rejected")
	}
	if err := m.Send("person@example.test", "Hello\r\nBcc: other@example.test", "body"); err == nil {
		t.Fatal("CRLF in subject should be rejected")
	}
}

func decodeBody(t *testing.T, raw string) string {
	t.Helper()
	parts := strings.SplitN(raw, "\r\n\r\n", 2)
	if len(parts) != 2 {
		t.Fatalf("message has no header separator:\n%s", raw)
	}
	decoded, err := io.ReadAll(quotedprintable.NewReader(strings.NewReader(parts[1])))
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	return string(decoded)
}
