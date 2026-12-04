#pragma once
#include <stdint.h>

// Effects belong to the ring. `static_white` used to be index 0; it is now the
// Downlight entity on endpoint 1, not an effect. `static_color` used to be
// index 1; it is now `effect: none` with a colour set, rendered by
// fx_ring_solid, which is deliberately not one of these.
//
// The enum is kept because the wire and Home Assistant mirror it positionally:
// the Z2M converter maps effect index -> name, and indices 6-15 are the custom
// slots (see src/slot_command.h). The per-scene parameter table that used to
// live here (kDefaultParams) is gone: the built-ins are now EffectRecipe data
// in effect_recipe.h, rendered by recipe_render().
enum EffectType : uint8_t {
    EFFECT_WARM_GRADIENT  = 0,
    EFFECT_COLOR_GRADIENT = 1,
    EFFECT_BREATHING      = 2,
    EFFECT_COLOR_CYCLE    = 3,
    EFFECT_CHASE          = 4,
    EFFECT_NIGHTLIGHT     = 5,
    EFFECT_COUNT          = 6
};

// Only the MODE_COLOR branch uses this: what fx_ring_solid needs to show a
// plain colour, built by ring_solid_params() in light_state.h. Scene mode no
// longer goes through EffectParams at all -- it renders a recipe.
struct EffectParams {
    EffectType type;
    uint8_t    hue;
    uint8_t    sat;
    uint8_t    brightness;
    uint8_t    speed;
};

