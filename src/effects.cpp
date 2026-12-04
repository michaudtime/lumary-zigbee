#include "effects.h"
#include "brightness.h"
#include "identify.h"

// The ring's two non-recipe renderers: a solid colour and the Identify blink.
// The six built-in effects used to be hand-written functions in this file;
// they are now DATA -- recipes in effect_recipe.h, walked by recipe_render()
// from the render loop -- which is what lets a custom slot render through the
// same path. This file still cannot compile on the host as-is: effects.h pulls
// in config.h, which includes driver/ledc.h (unlike pixel_encode.h and
// recipe_render.h, which are deliberately kept host-clean).

void fx_ring_solid(const EffectParams& p, CRGB* leds, bool light_on) {
    const CRGB c = light_on ? scale_brightness_gamma(hsv_to_rgb(p.hue, p.sat, 255), p.brightness)
                            : CRGB{};
    for (int i = 0; i < RING_NUM_LEDS; i++) leds[i] = c;
}

// Blue was chosen because nothing else the fixture does looks like it: no
// recipe or colour setting produces a blinking blue ring, so there is no
// ambiguity about which can in the ceiling is being identified.
void fx_identify(uint32_t elapsed_ms, CRGB* leds) {
    const bool lit = (elapsed_ms % IDENTIFY_BLINK_PERIOD_MS) < (IDENTIFY_BLINK_PERIOD_MS / 2);
    const CRGB c   = lit ? CRGB{0, 0, 255} : CRGB{};
    for (int i = 0; i < RING_NUM_LEDS; i++) leds[i] = c;
}
