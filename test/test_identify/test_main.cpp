// Native (host) tests for the identify overlay's timing.
// Run: pio test -e native
#include <unity.h>
#include "identify.h"

void setUp(void) {}
void tearDown(void) {}

void test_active_before_the_deadline(void) {
    TEST_ASSERT_TRUE(identify_active(1000, 4000));
}

void test_inactive_after_the_deadline(void) {
    TEST_ASSERT_FALSE(identify_active(5000, 4000));
}

void test_inactive_exactly_on_the_deadline(void) {
    TEST_ASSERT_FALSE(identify_active(4000, 4000));
}

// ZCL: writing IdentifyTime = 0 means "stop identifying". The caller encodes
// that as a deadline of now, so it must read as inactive immediately rather
// than scheduling a zero-length blink.
void test_cancel_reads_as_inactive(void) {
    TEST_ASSERT_FALSE(identify_active(12345, 12345));
}

// millis() wraps about every 49.7 days and these fixtures stay powered for
// months. A naive now < until would leave the ring blinking for weeks when an
// identify command straddles the wrap.
void test_active_across_the_millis_wrap(void) {
    const uint32_t now   = 0xFFFFFF00;   // 256 ms before wrap
    const uint32_t until = now + 3000;   // wraps around to 0x00000B9C
    TEST_ASSERT_TRUE(identify_active(now, until));
    TEST_ASSERT_TRUE(identify_active(0x00000500, until));   // after the wrap, still inside
    TEST_ASSERT_FALSE(identify_active(0x00001000, until));  // after the wrap, past it
}

// Regression: a board that boots with until=0 and runs for > 24.855 days
// (millis() >= 0x80000000) must NOT enter identify mode.
void test_inactive_after_24_85_days_from_boot(void) {
    TEST_ASSERT_FALSE(identify_active(0x80000000u, 0));
    TEST_ASSERT_FALSE(identify_active(0xFFFFFFFFu, 0));
}

void test_deadline_cancel_returns_zero(void) {
    TEST_ASSERT_EQUAL_UINT32(0u, identify_deadline(12345u, 0));
}

// A real deadline that wraps onto the 0 sentinel is nudged to 1.
void test_deadline_nudges_zero_to_one(void) {
    const uint32_t now   = 0xFFFFFC18u;   // now + 1000 == 0
    const uint32_t until = identify_deadline(now, 1);
    TEST_ASSERT_EQUAL_UINT32(1u, until);
    TEST_ASSERT_TRUE(identify_active(now, until));
    TEST_ASSERT_FALSE(identify_active(1u, until));
}

// Once an identify expires, polling clears the slot to 0 so it never
// re-triggers 24.855 days later.
void test_poll_clears_expired_deadline_before_wrap(void) {
    std::atomic<uint32_t> slot{identify_deadline(1000u, 3)};
    TEST_ASSERT_TRUE(identify_poll(slot, 2000u));
    TEST_ASSERT_FALSE(identify_poll(slot, 4000u));
    TEST_ASSERT_EQUAL_UINT32(0u, slot.load());
    TEST_ASSERT_FALSE(identify_poll(slot, 4000u + 0x80000000u));
    TEST_ASSERT_FALSE(identify_poll(slot, 0xFFFFFFFFu));
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_active_before_the_deadline);
    RUN_TEST(test_inactive_after_the_deadline);
    RUN_TEST(test_inactive_exactly_on_the_deadline);
    RUN_TEST(test_cancel_reads_as_inactive);
    RUN_TEST(test_active_across_the_millis_wrap);
    RUN_TEST(test_inactive_after_24_85_days_from_boot);
    RUN_TEST(test_deadline_cancel_returns_zero);
    RUN_TEST(test_deadline_nudges_zero_to_one);
    RUN_TEST(test_poll_clears_expired_deadline_before_wrap);
    return UNITY_END();
}
