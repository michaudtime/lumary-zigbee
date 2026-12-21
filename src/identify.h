#pragma once
#include <atomic>
#include <stdint.h>

// Timing for the Identify overlay. Deliberately free of ESP-IDF headers so it
// can be unit-tested on the host, like light_state.h.
//
// Identify is an overlay, not a light state: nothing in FixtureState changes
// while it runs, so when the deadline passes the fixture simply resumes.

// Full blink cycle: 250 ms lit, 250 ms dark.
#define IDENTIFY_BLINK_PERIOD_MS 500

// 0 is the "not identifying" sentinel; a real deadline landing on 0 is nudged
// to 1 so an idle or expired slot never wraps into active 24.85 days later.
inline uint32_t identify_deadline(uint32_t now, uint16_t time_s) {
    if (time_s == 0) return 0;
    const uint32_t until = now + uint32_t(time_s) * 1000u;
    return until == 0 ? 1u : until;
}

inline bool identify_active(uint32_t now, uint32_t until) {
    return until != 0 && int32_t(now - until) < 0;
}

// Checks the shared deadline and clears it once expired without clobbering a
// concurrent write from the Zigbee task.
inline bool identify_poll(std::atomic<uint32_t>& until_slot, uint32_t now) {
    uint32_t until = until_slot.load(std::memory_order_acquire);
    if (until == 0) return false;
    if (identify_active(now, until)) return true;
    until_slot.compare_exchange_strong(until, 0u, std::memory_order_acq_rel);
    return false;
}
