#pragma once
#include <stdint.h>
#include <stdbool.h>
#include "effect_recipe.h"
#include "slot_command.h"   // SLOT_NAME_MAX

// The ten user-defined effect slots. They live in their OWN NVS namespace
// (SLOT_NVS_NAMESPACE in config.h) that no firmware update ever erases or
// reseeds -- the global constraint from spec §3.2's reseed hazard. "Occupied"
// means the r<slot> recipe blob exists and passes recipe_is_valid(); a name
// can only exist on an occupied slot, so the designer never shows "(unnamed)"
// for a slot that lists as empty (Review Focus 4).

void slot_store_init();                                    // nvs_open only; NEVER erases
bool slot_store_load(uint8_t slot, EffectRecipe* out);       // false if absent, wrong size, or invalid
bool slot_store_save(uint8_t slot, const EffectRecipe& r);   // blob + commit
// True if a name key exists; out is filled with "" either way.
bool slot_store_get_name(uint8_t slot, char out[SLOT_NAME_MAX + 1]);
// False if the slot is not occupied -- a name without a recipe is a lie.
bool slot_store_set_name(uint8_t slot, const char* name);
void slot_store_clear(uint8_t slot);                         // erases both keys + commit
