#include "scene_store.h"
#include "config.h"
#include "nvs_flash.h"
#include "nvs.h"

static nvs_handle_t s_nvs;

void scene_store_init() {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    nvs_open(NVS_NAMESPACE, NVS_READWRITE, &s_nvs);

    // Only a fresh or version-changed store gets initialized. The old seeding
    // loop wrote one EffectParams per scene here; scene parameters are no
    // longer stored, so only the active-scene index and the format marker are.
    uint8_t ver = 0;
    if (nvs_get_u8(s_nvs, NVS_KEY_FMT_VER, &ver) != ESP_OK || ver != NVS_FMT_VER_CURRENT) {
        nvs_set_u8(s_nvs, NVS_KEY_ACTIVE_SCENE, 0);
        nvs_set_u8(s_nvs, NVS_KEY_FMT_VER, NVS_FMT_VER_CURRENT);
        nvs_commit(s_nvs);
    }
}

uint8_t scene_store_get_active() {
    uint8_t idx = 0;
    nvs_get_u8(s_nvs, NVS_KEY_ACTIVE_SCENE, &idx);
    if (idx >= NVS_MAX_SCENES) idx = 0;
    return idx;
}

void scene_store_set_active(uint8_t index) {
    if (index >= NVS_MAX_SCENES) index = 0;
    nvs_set_u8(s_nvs, NVS_KEY_ACTIVE_SCENE, index);
    nvs_commit(s_nvs);
}
