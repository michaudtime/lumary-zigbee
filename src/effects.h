#pragma once
#include "effect_params.h"
#include "color.h"
#include "config.h"

// The ring's two non-recipe renderers. Everything else -- the six built-in
// effects and any custom slot -- is DATA: an EffectRecipe walked by
// recipe_render(). See effect_recipe.h and recipe_render.h.

// The Identify blink. Deliberately not a recipe: the recipe table is
// positionally indexed by both Home Assistant's effect_list and the NVS
// active-scene store, so adding identify there would put it in the effect
// dropdown and in the scene table. It is an overlay the render loop draws
// instead of the running recipe, not something a user can select.
void fx_identify(uint32_t elapsed_ms, CRGB* leds);

// The ring showing a plain colour rather than running a recipe -- what
// MODE_COLOR renders. Deliberately not a recipe either, for the same reason
// fx_identify is not: "solid colour" is `effect: none`, not a selectable one.
void fx_ring_solid(const EffectParams& p, CRGB* leds, bool light_on);
