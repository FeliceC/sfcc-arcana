import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";

type ClassReference = abstract new (...args: never[]) => unknown;

/** Classes Nest would have to inject into this class's constructor; tokens given with @Inject() are not classes. */
const constructorClasses = (target: ClassReference): ClassReference[] =>
  ((Reflect.getMetadata("design:paramtypes", target) ?? []) as unknown[])
    .filter((parameter): parameter is ClassReference => typeof parameter === "function" && parameter !== Object);

describe("AppModule", () => {
  // A provider lost in a merge only shows when the app starts: catch it here instead.
  it("provides every service its controllers and services need", () => {
    const providers = Reflect.getMetadata("providers", AppModule) as ClassReference[];
    const controllers = Reflect.getMetadata("controllers", AppModule) as ClassReference[];
    const provided = new Set(providers);
    const missing = [...controllers, ...providers].flatMap((owner) =>
      constructorClasses(owner).filter((dependency) => !provided.has(dependency)).map((dependency) => `${owner.name} needs ${dependency.name}`));
    expect(missing).toEqual([]);
  });
});
