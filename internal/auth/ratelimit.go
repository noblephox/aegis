package auth

import (
	"slices"
	"sort"
	"sync"
	"time"
)

// FailureLimiter tracks failed authentication attempts per key (an address, a
// name, or both) over a sliding window to prevent brute-force attacks.
type FailureLimiter struct {
	limit  int
	window time.Duration

	mu      sync.Mutex
	buckets map[string][]time.Time
}

func NewFailureLimiter(limit int, window time.Duration) *FailureLimiter {
	if limit <= 0 {
		limit = 10
	}
	if window <= 0 {
		window = time.Minute
	}
	return &FailureLimiter{
		limit:   limit,
		window:  window,
		buckets: make(map[string][]time.Time),
	}
}

// RetryAfter returns (true, waitDuration) when key is currently rate-limited.
func (l *FailureLimiter) RetryAfter(key string, now time.Time) (bool, time.Duration) {
	if key == "" {
		return false, 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	kept := l.pruneLocked(key, now)
	if len(kept) < l.limit {
		return false, 0
	}
	wait := l.window - now.Sub(kept[len(kept)-l.limit])
	if wait < time.Second {
		wait = time.Second
	}
	return true, wait
}

const maxLimiterBuckets = 8192

func (l *FailureLimiter) RecordFailure(key string, now time.Time) {
	if key == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.buckets) >= maxLimiterBuckets {
		cutoff := now.Add(-l.window)
		for k, times := range l.buckets {
			if len(times) == 0 || times[len(times)-1].Before(cutoff) {
				delete(l.buckets, k)
			}
		}
		if len(l.buckets) >= maxLimiterBuckets {
			type bucketAge struct {
				key  string
				last time.Time
			}
			entries := make([]bucketAge, 0, len(l.buckets))
			for k, times := range l.buckets {
				var last time.Time
				if len(times) > 0 {
					last = times[len(times)-1]
				}
				entries = append(entries, bucketAge{key: k, last: last})
			}
			sort.Slice(entries, func(i, j int) bool {
				return entries[i].last.Before(entries[j].last)
			})
			evict := len(entries) - maxLimiterBuckets/2
			for i := 0; i < evict; i++ {
				delete(l.buckets, entries[i].key)
			}
		}
	}
	kept := l.pruneLocked(key, now)
	if most := l.limit + spareFailures; len(kept) >= most {
		kept = kept[len(kept)-most+1:]
	}
	l.buckets[key] = append(kept, now)
}

// spareFailures are kept beyond the limit, so that Forget leaves as many as
// there were.
const spareFailures = 8

// Ensure records a failure again that a Reset has dropped meanwhile.
func (l *FailureLimiter) Ensure(key string, at time.Time) {
	l.mu.Lock()
	there := slices.ContainsFunc(l.buckets[key], at.Equal)
	l.mu.Unlock()
	if !there {
		l.RecordFailure(key, at)
	}
}

// Forget takes back a failure recorded at that time.
func (l *FailureLimiter) Forget(key string, at time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	times := l.buckets[key]
	if i := slices.IndexFunc(times, at.Equal); i >= 0 {
		l.buckets[key] = slices.Concat(times[:i], times[i+1:])
	}
}

func (l *FailureLimiter) Reset(key string) {
	if key == "" {
		return
	}
	l.mu.Lock()
	delete(l.buckets, key)
	l.mu.Unlock()
}

func (l *FailureLimiter) pruneLocked(key string, now time.Time) []time.Time {
	times := l.buckets[key]
	if len(times) == 0 {
		return nil
	}
	cutoff := now.Add(-l.window)
	idx := 0
	for idx < len(times) && times[idx].Before(cutoff) {
		idx++
	}
	if idx == len(times) {
		delete(l.buckets, key)
		return nil
	}
	kept := times[idx:]
	l.buckets[key] = kept
	return kept
}
