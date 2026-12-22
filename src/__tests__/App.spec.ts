import { describe, expect, it } from "vitest";
import { defineComponent, h } from "vue";
import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import App from "../App.vue";

describe("App", () => {
  it("provides the router outlet and mounts a routed view", async () => {
    const HomeStub = defineComponent({
      setup() {
        return () => h("main", "BITNP home ready");
      },
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/", component: HomeStub }],
    });
    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } });
    await router.isReady();
    expect(wrapper.text()).toContain("BITNP home ready");
    wrapper.unmount();
  });
});
