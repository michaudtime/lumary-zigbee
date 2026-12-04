// Native (host) tests for the slot command codec. All parsing of off-air bytes
// and all building of report payloads lives in src/slot_command.h, kept free of
// ESP-IDF headers so these tests can run on the host.
// Run: scripts\run-native-tests.bat
#include <unity.h>
#include <string.h>
#include "slot_command.h"

void setUp(void) {}
void tearDown(void) {}

// ── bounds ────────────────────────────────────────────────────────────────
// Wire indices are 6..15 (SLOT_FIRST..SLOT_FIRST+SLOT_COUNT-1); user-facing
// 1..10 mapping happens in the Z2M converter, never here.

void test_slot_index_bounds(void) {
    TEST_ASSERT_FALSE(slot_index_valid(5));
    TEST_ASSERT_TRUE(slot_index_valid(6));
    TEST_ASSERT_TRUE(slot_index_valid(15));
    TEST_ASSERT_FALSE(slot_index_valid(16));
    TEST_ASSERT_FALSE(slot_index_valid(0xFF));
}

// ── save: [slot][27][27 recipe bytes], n == 29 ───────────────────────────

static uint16_t build_save(uint8_t slot, const EffectRecipe& r, uint8_t* buf) {
    buf[0] = slot;
    buf[1] = sizeof(EffectRecipe);
    memcpy(&buf[2], &r, sizeof(EffectRecipe));
    return 2 + sizeof(EffectRecipe);
}

void test_parse_save_round_trips_a_builtin(void) {
    uint8_t buf[64];
    const uint16_t n = build_save(9, kDefaultRecipes[4], buf);
    TEST_ASSERT_EQUAL_UINT16(29, n);
    uint8_t slot = 0xEE;
    EffectRecipe out;
    memset(&out, 0xEE, sizeof(out));
    TEST_ASSERT_TRUE(slot_parse_save(buf, n, &slot, &out));
    TEST_ASSERT_EQUAL_UINT8(9, slot);
    TEST_ASSERT_EQUAL_MEMORY(&kDefaultRecipes[4], &out, sizeof(EffectRecipe));
}

void test_parse_save_rejects(void) {
    uint8_t buf[64];
    uint8_t slot = 0xEE;
    EffectRecipe out;
    const uint16_t n = build_save(9, kDefaultRecipes[0], buf);

    TEST_ASSERT_FALSE(slot_parse_save(buf, n - 1, &slot, &out));   // one byte short
    TEST_ASSERT_FALSE(slot_parse_save(buf, n + 1, &slot, &out));   // one byte over
    buf[1] = sizeof(EffectRecipe) - 1;                              // len byte lies
    TEST_ASSERT_FALSE(slot_parse_save(buf, n, &slot, &out));
    buf[1] = sizeof(EffectRecipe);
    buf[0] = 5;                                                     // slot below range
    TEST_ASSERT_FALSE(slot_parse_save(buf, n, &slot, &out));
    buf[0] = 16;                                                       // slot above range
    TEST_ASSERT_FALSE(slot_parse_save(buf, n, &slot, &out));
    buf[0] = 9;
    EffectRecipe bad = kDefaultRecipes[0];
    bad.version = RECIPE_VERSION + 1;                                  // unknown recipe version
    memcpy(&buf[2], &bad, sizeof(bad));
    TEST_ASSERT_FALSE(slot_parse_save(buf, n, &slot, &out));
}

// ── name: [slot][len <= 12][len chars], n == 2 + len ────────────────────

void test_parse_name_accepts_12_and_empty(void) {
    uint8_t buf[32];
    char out[SLOT_NAME_MAX + 1];
    uint8_t slot = 0xEE;
    memset(out, 'X', sizeof(out));

    buf[0] = 6;
    buf[1] = SLOT_NAME_MAX;
    memcpy(&buf[2], "Night Servic", SLOT_NAME_MAX);
    TEST_ASSERT_TRUE(slot_parse_name(buf, 2 + SLOT_NAME_MAX, &slot, out));
    TEST_ASSERT_EQUAL_UINT8(6, slot);
    TEST_ASSERT_EQUAL_STRING_LEN("Night Servic", out, SLOT_NAME_MAX);
    TEST_ASSERT_EQUAL_UINT8('\0', out[SLOT_NAME_MAX]);              // NUL-terminated

    buf[0] = 7;
    buf[1] = 0;
    TEST_ASSERT_TRUE(slot_parse_name(buf, 2, &slot, out));
    TEST_ASSERT_EQUAL_UINT8(7, slot);
    TEST_ASSERT_EQUAL_UINT8('\0', out[0]);
}

void test_parse_name_rejects(void) {
    uint8_t buf[32];
    char out[SLOT_NAME_MAX + 1];
    uint8_t slot = 0xEE;

    buf[0] = 6;
    buf[1] = SLOT_NAME_MAX + 1;                                       // len over the cap
    memset(&buf[2], 'a', SLOT_NAME_MAX + 1);
    TEST_ASSERT_FALSE(slot_parse_name(buf, 2 + SLOT_NAME_MAX + 1, &slot, out));

    buf[1] = SLOT_NAME_MAX;                                             // len byte disagrees with n
    TEST_ASSERT_FALSE(slot_parse_name(buf, 2 + SLOT_NAME_MAX - 1, &slot, out));

    buf[1] = 4;                                                           // non-printable 0x07
    memset(&buf[2], 0x07, 4);
    TEST_ASSERT_FALSE(slot_parse_name(buf, 2 + 4, &slot, out));

    memset(&buf[2], 0x80, 4);                                                  // high bit set
    TEST_ASSERT_FALSE(slot_parse_name(buf, 2 + 4, &slot, out));
}

// ── query: [seq][slot], n == 2 -- clear: [slot], n == 1 ─────────────────

void test_parse_query_and_clear_sizes(void) {
    uint8_t buf[8];
    uint8_t seq = 0xEE, slot = 0xEE;

    buf[0] = 42;
    buf[1] = 9;
    TEST_ASSERT_TRUE(slot_parse_query(buf, 2, &seq, &slot));
    TEST_ASSERT_EQUAL_UINT8(42, seq);
    TEST_ASSERT_EQUAL_UINT8(9, slot);
    TEST_ASSERT_FALSE(slot_parse_query(buf, 1, &seq, &slot));
    TEST_ASSERT_FALSE(slot_parse_query(buf, 3, &seq, &slot));
    buf[1] = 5;                                                                    // slot out of range
    TEST_ASSERT_FALSE(slot_parse_query(buf, 2, &seq, &slot));

    buf[0] = 15;
    TEST_ASSERT_TRUE(slot_parse_clear(buf, 1, &slot));
    TEST_ASSERT_EQUAL_UINT8(15, slot);
    TEST_ASSERT_FALSE(slot_parse_clear(buf, 2, &slot));
    buf[0] = 5;
    TEST_ASSERT_FALSE(slot_parse_clear(buf, 1, &slot));
}

// ── reports: [seq][slot][occupied][len][data] ────────────────────────────

void test_encode_report_occupied(void) {
    uint8_t out[SLOT_REPORT_MAX];
    const uint16_t n = slot_encode_report(42, 6, &kDefaultRecipes[0], out);
    TEST_ASSERT_EQUAL_UINT16(SLOT_REPORT_MAX, n);                       // 4 + 27 = 31
    TEST_ASSERT_EQUAL_UINT8(42, out[0]);
    TEST_ASSERT_EQUAL_UINT8(6, out[1]);
    TEST_ASSERT_EQUAL_UINT8(1, out[2]);
    TEST_ASSERT_EQUAL_UINT8(sizeof(EffectRecipe), out[3]);
    TEST_ASSERT_EQUAL_MEMORY(&kDefaultRecipes[0], &out[4], sizeof(EffectRecipe));
}

void test_encode_report_empty(void) {
    uint8_t out[SLOT_REPORT_MAX];
    const uint16_t n = slot_encode_report(7, 15, nullptr, out);
    TEST_ASSERT_EQUAL_UINT16(4, n);
    TEST_ASSERT_EQUAL_UINT8(7, out[0]);
    TEST_ASSERT_EQUAL_UINT8(15, out[1]);
    TEST_ASSERT_EQUAL_UINT8(0, out[2]);
    TEST_ASSERT_EQUAL_UINT8(0, out[3]);
}

// Review Focus 4: power lost between saveRecipe and setSlotName must read back
// as occupied-with-empty-name, never as empty.
void test_encode_name_report_unnamed_is_occupied(void) {
    uint8_t out[SLOT_NAME_REPORT_MAX];

    const uint16_t n = slot_encode_name_report(3, 8, "", out);
    TEST_ASSERT_EQUAL_UINT16(4, n);
    TEST_ASSERT_EQUAL_UINT8(3, out[0]);
    TEST_ASSERT_EQUAL_UINT8(8, out[1]);
    TEST_ASSERT_EQUAL_UINT8(1, out[2]);                                  // occupied
    TEST_ASSERT_EQUAL_UINT8(0, out[3]);

    TEST_ASSERT_EQUAL_UINT16(4, slot_encode_name_report(3, 8, nullptr, out));
    TEST_ASSERT_EQUAL_UINT8(0, out[2]);                                   // not occupied
    TEST_ASSERT_EQUAL_UINT8(0, out[3]);

    TEST_ASSERT_EQUAL_UINT16(SLOT_NAME_REPORT_MAX, slot_encode_name_report(3, 8, "Night Servic", out));
    TEST_ASSERT_EQUAL_UINT8(1, out[2]);
    TEST_ASSERT_EQUAL_UINT8(SLOT_NAME_MAX, out[3]);
    TEST_ASSERT_EQUAL_MEMORY("Night Servic", &out[4], SLOT_NAME_MAX);
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_slot_index_bounds);
    RUN_TEST(test_parse_save_round_trips_a_builtin);
    RUN_TEST(test_parse_save_rejects);
    RUN_TEST(test_parse_name_accepts_12_and_empty);
    RUN_TEST(test_parse_name_rejects);
    RUN_TEST(test_parse_query_and_clear_sizes);
    RUN_TEST(test_encode_report_occupied);
    RUN_TEST(test_encode_report_empty);
    RUN_TEST(test_encode_name_report_unnamed_is_occupied);
    return UNITY_END();
}
