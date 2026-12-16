package auth

import (
	"sort"
	"sync"
	"time"
)

// FailureLimiter tracks failed authentication attempts per key (client IP and login)
// over a sliding window to prevent brute-force attacks against HTTP Basic Auth.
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

func (l *FailureLimiter) IsLimited(key string, now time.Time) bool {
	if key == "" {
		return false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.pruneLocked(key, now)) >= l.limit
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
		// Hard bound even under active distinct-key flood: deterministically evict
		// the half with the oldest last-attempt timestamps (LRU-like) rather than
		// iterating the Go map in random order.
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
	l.buckets[key] = append(kept, now)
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
