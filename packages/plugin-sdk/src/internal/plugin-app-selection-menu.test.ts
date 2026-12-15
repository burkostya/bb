import { describe, expect, it } from "vitest";
import { collectPluginAppRegistrations } from "./plugin-app-collector.js";

const Menu = () => null;
const OtherMenu = () => null;

describe("experimental_selectionMenu registration", () => {
  it("collects the registration with its component", () => {
    const captured = collectPluginAppRegistrations({
      __bbPluginApp: true,
      setup(app) {
        app.slots.experimental_selectionMenu({ id: "pretty", component: Menu });
      },
    });
    expect(captured.selectionMenus).toEqual([
      { id: "pretty", component: Menu },
    ]);
  });

  it("rejects invalid ids, duplicate ids, and missing components", () => {
    const register =
      (...registrations: unknown[]) =>
      () =>
        collectPluginAppRegistrations({
          __bbPluginApp: true,
          setup(app) {
            for (const registration of registrations) {
              app.slots.experimental_selectionMenu(
                // @ts-expect-error Exercise the JavaScript registration boundary.
                registration,
              );
            }
          },
        });
    expect(register({ id: "not valid", component: Menu })).toThrow(
      /slots\.experimental_selectionMenu: "id" must match/u,
    );
    expect(
      register(
        { id: "pretty", component: Menu },
        { id: "pretty", component: OtherMenu },
      ),
    ).toThrow(/slots\.experimental_selectionMenu: duplicate id "pretty"/u);
    expect(register({ id: "pretty" })).toThrow(
      /slots\.experimental_selectionMenu: "component" must be a React component function/u,
    );
  });
});
