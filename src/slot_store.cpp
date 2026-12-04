#include "slot_store.h"
#include "config.h"
#include "nvs_flash.h"
#include "nvs.h"
#include <stdio.h>
#include <string.h>

// Keys are r<slot> for the 27-byte recipe blob and n<slot> for the name.
// "r" and "n" + up to two digits stay far inside NVS's key-length limit.
static void blob_key(uint8_t slot, char out[8]) { snprintf(out, 8, "r%u", slot); }
static void name_key(uint8_t slot, char out[8]) { snprintf(out, 8, "n%u", slot); }

static nvs_handle_t s_slots;

// nvs_flash_init() is idempotent (scene_store_init() already called it); the
// namespace is opened read-write here and nowhere else. Deliberately no erase,
// no seeding, no version key: user slots outlive every firmware update.
void slot_store_init() {
    nvs_flash_init();
    nvs_open(SLOT_NVS_NAMESPACE, NVS_READWRITE, &s_slots);
}

bool slot_store_load(uint8_t slot, EffectRecipe* out) {
    if (!slot_index_valid(slot)) return false;
    char key[8];
    blob_key(slot, key);
    size_t len = sizeof(EffectRecipe);
    // Re-validate what is read, not just what is written: a blob from a
    // different RECIPE_VERSION, or one a power loss truncated, must never
    // reach the renderer.
    if (nvs_get_blob(s_slots, key, out, &len) != ESP_OK) return false;
    if (len != sizeof(EffectRecipe)) return false;
    return recipe_is_valid(*out);
}

bool slot_store_save(uint8_t slot, const EffectRecipe& r) {
    if (!slot_index_valid(slot) || !recipe_is_valid(r)) return false;
    char key[8];
    blob_key(slot, key);
    if (nvs_set_blob(s_slots, key, &r, sizeof(EffectRecipe)) != ESP_OK) return false;
    return nvs_commit(s_slots) == ESP_OK;
}

bool slot_store_get_name(uint8_t slot, char out[SLOT_NAME_MAX + 1]) {
    out[0] = '\0';
    if (!slot_index_valid(slot)) return false;
    char key[8];
    name_key(slot, key);
    size_t len = SLOT_NAME_MAX + 1;
    if (nvs_get_str(s_slots, key, out, &len) != ESP_OK) return false;
    return true;
}

bool slot_store_set_name(uint8_t slot, const char* name) {
    if (!slot_index_valid(slot)) return false;
    // A name without a recipe would show as "(unnamed)" for a slot that
    // lists as empty -- Review Focus 4's mirror image. Refuse it.
    EffectRecipe tmp;
    if (!slot_store_load(slot, &tmp)) return false;
    char key[8];
    name_key(slot, key);
    if (nvs_set_str(s_slots, key, name) != ESP_OK) return false;
    return nvs_commit(s_slots) == ESP_OK;
}

void slot_store_clear(uint8_t slot) {
    if (!slot_index_valid(slot)) return;
    char key[8];
    blob_key(slot, key);
    nvs_erase_key(s_slots, key);          // ESP_ERR_NVS_NOT_FOUND if absent: fine
    name_key(slot, key);
    nvs_erase_key(s_slots, key);
    nvs_commit(s_slots);
}
