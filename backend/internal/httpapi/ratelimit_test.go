package httpapi

import (
	"fmt"
	"testing"
	"time"
)

func TestRateLimiterBudgetsArePerKey(t *testing.T) {
	limiter := newRateLimiter(3)
	for i := 0; i < 3; i++ {
		if !limiter.allow("a") {
			t.Fatalf("request %d for key a should be allowed", i+1)
		}
	}
	if limiter.allow("a") {
		t.Fatal("the fourth request for key a should be denied")
	}
	if !limiter.allow("b") {
		t.Fatal("key b must keep its own budget while key a is exhausted")
	}
}

func TestRateLimiterForgetsHitsOutsideTheWindow(t *testing.T) {
	limiter := newRateLimiter(1)
	limiter.hits["a"] = []time.Time{time.Now().Add(-2 * time.Minute)}
	if !limiter.allow("a") {
		t.Fatal("a hit from two minutes ago must not count against the window")
	}
}

func TestRateLimiterReclaimsStaleKeys(t *testing.T) {
	limiter := newRateLimiter(10)
	limiter.hits["stale"] = []time.Time{time.Now().Add(-2 * time.Minute)}
	for i := 0; i < 10001; i++ {
		limiter.hits[fmt.Sprintf("k%d", i)] = []time.Time{time.Now()}
	}
	limiter.allow("fresh")
	if _, ok := limiter.hits["stale"]; ok {
		t.Fatal("a key whose newest hit aged out should be deleted")
	}
	if _, ok := limiter.hits["fresh"]; !ok {
		t.Fatal("the key being served must survive the sweep")
	}
}
