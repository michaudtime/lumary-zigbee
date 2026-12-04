#pragma once
#include <stdint.h>
#include <stdbool.h>

// Tracks only WHICH scene index is active, so a power cycle comes back on it.
// The per-scene EffectParams table that used to live in NVS is gone: the
// built-ins are EffectRecipe data in flash (effect_recipe.h), and custom slots
// get their own NVS namespace in Task 4 (src/slot_store.cpp) that a format
// bump must never erase.

void    scene_store_init();
uint8_t scene_store_get_active();
void    scene_store_set_active(uint8_t index);
