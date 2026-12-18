import { describe, it, expect } from "vitest";
import { defineComponent, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

import { mount } from "@vue/test-utils";
import App from "../App.vue";

const StubHome = defineComponent({
  setup() {
    return () => h("main", "Home route");
  },
});

describe("App", () => {
  it("renders the matched route", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/", component: StubHome }],
    });

    await router.push("/");
    await router.isReady();

    const wrapper = mount(App, {
      global: {
        plugins: [router],
      },
    });

    expect(wrapper.text()).toContain("Home route");
  });
});
