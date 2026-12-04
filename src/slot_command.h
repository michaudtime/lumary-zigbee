#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "effect_recipe.h"

// The slot command codec: every place off-air bytes are parsed and every reply
// payload is built. Deliberately free of ESP-IDF headers so the host tests
// (test/test_slot_command) can exercise the exact bytes the radio will deliver.
// zigbee_light.cpp is the thin adapter that feeds it and sends the results.
//
// Inbound layouts follow ZCL parameter order; OCTET_STR / CHAR_STR parameters
// arrive as a length byte plus the data. Wire slot indices are SLOT_FIRST..
// SLOT_FIRST+SLOT_COUNT-1 (6..15); the user-facing 1..10 mapping lives in the
// Z2M converter, never here.
//
// Reports are [seq][slot][occupied][len][data]. Every read carries the caller's
// seq byte so a stale Z2M-cached report can never answer a new question
// (Review Focus 1); the helper matches on it.

#define SLOT_FIRST    6
#define SLOT_COUNT    10
#define SLOT_NAME_MAX 12
#define SLOT_REPORT_MAX       (4 + sizeof(EffectRecipe))   // 31
#define SLOT_NAME_REPORT_MAX  (4 + SLOT_NAME_MAX)          // 16

inline bool slot_index_valid(uint8_t slot) {
    return slot >= SLOT_FIRST && slot < SLOT_FIRST + SLOT_COUNT;
}

// save: [slot][27][27 recipe bytes], n == 29.
// Rejects, never clamps: a recipe that means something other than what was sent
// is worse than one that is refused (recipe_is_valid's contract).
inline bool slot_parse_save(const uint8_t* p, uint16_t n, uint8_t* slot, EffectRecipe* out) {
    if (n != 2 + sizeof(EffectRecipe)) return false;
    if (!slot_index_valid(p[0])) return false;
    if (p[1] != sizeof(EffectRecipe)) return false;
    *slot = p[0];
    memcpy(out, &p[2], sizeof(EffectRecipe));
    return recipe_is_valid(*out);
}

// name: [slot][len <= 12][len chars], n == 2 + len. Printable ASCII only
// (0x20-0x7E): the name is stored on the device and echoed by the designer.
inline bool slot_parse_name(const uint8_t* p, uint16_t n, uint8_t* slot, char out[SLOT_NAME_MAX + 1]) {
    if (n < 2) return false;
    const uint8_t len = p[1];
    if (len > SLOT_NAME_MAX) return false;
    if (n != 2 + len) return false;
    if (!slot_index_valid(p[0])) return false;
    for (uint8_t i = 0; i < len; i++) {
        const uint8_t c = p[2 + i];
        if (c < 0x20 || c > 0x7E) return false;
        out[i] = (char)c;
    }
    out[len] = '\0';
    *slot = p[0];
    return true;
}

// query: [seq][slot], n == 2. The seq byte is the caller's own counter, echoed
// back in the report so the helper can tell a fresh answer from a cached one.
inline bool slot_parse_query(const uint8_t* p, uint16_t n, uint8_t* seq, uint8_t* slot) {
    if (n != 2) return false;
    if (!slot_index_valid(p[1])) return false;
    *seq  = p[0];
    *slot = p[1];
    return true;
}

// clear: [slot], n == 1.
inline bool slot_parse_clear(const uint8_t* p, uint16_t n, uint8_t* slot) {
    if (n != 1) return false;
    if (!slot_index_valid(p[0])) return false;
    *slot = p[0];
    return true;
}

// Report for a slot read. r == nullptr: the slot is empty -> occupied 0, len 0.
inline uint16_t slot_encode_report(uint8_t seq, uint8_t slot, const EffectRecipe* r, uint8_t* out) {
    out[0] = seq;
    out[1] = slot;
    if (r == nullptr) {
        out[2] = 0;
        out[3] = 0;
        return 4;
    }
    out[2] = 1;
    out[3] = sizeof(EffectRecipe);
    memcpy(&out[4], r, sizeof(EffectRecipe));
    return 4 + sizeof(EffectRecipe);
}

// Report for a slot-name read. name == nullptr: the slot holds no recipe, so
// there is no name to report -> occupied 0. name == "": the recipe exists but
// was never named (power lost mid-sequence, Review Focus 4) -> occupied 1,
// len 0. Never encode "empty" for an occupied slot.
inline uint16_t slot_encode_name_report(uint8_t seq, uint8_t slot, const char* name, uint8_t* out) {
    out[0] = seq;
    out[1] = slot;
    if (name == nullptr) {
        out[2] = 0;
        out[3] = 0;
        return 4;
    }
    const uint8_t len = (uint8_t)strlen(name);   // callers pass <= SLOT_NAME_MAX
    out[2] = 1;
    out[3] = len;
    memcpy(&out[4], name, len);
    return 4 + len;
}
