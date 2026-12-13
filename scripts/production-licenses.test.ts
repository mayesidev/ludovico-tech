import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertAllowedProductionLicenses,
  thirdPartyNotices,
} from "./production-licenses";

describe("production dependency licenses", () => {
  it("accepts only the reviewed production license set", () => {
    expect(() =>
      assertAllowedProductionLicenses({
        "Apache-2.0": [{ name: "synthetic-apache-package" }],
        ISC: [{ name: "synthetic-isc-package" }],
        MIT: [{ name: "synthetic-mit-package" }],
      }),
    ).not.toThrow();
  });

  it("fails closed for new licenses and malformed reports", () => {
    expect(() =>
      assertAllowedProductionLicenses({
        GPL: [{ name: "synthetic-unreviewed-package" }],
      }),
    ).toThrow(/GPL/);
    expect(() => assertAllowedProductionLicenses({})).toThrow();
    expect(() => assertAllowedProductionLicenses([])).toThrow();
    expect(() => assertAllowedProductionLicenses({ MIT: null })).toThrow();
  });

  it("requires the license text and preserves additional notices", () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), "notices-"));
    const pkg = { name: "example", version: "1.0.0", license: "MIT" };
    writeFileSync(join(directory.path, "package.json"), JSON.stringify(pkg));
    const report = { MIT: [{ name: pkg.name, paths: [directory.path] }] };
    writeFileSync(join(directory.path, "NOTICE.txt"), "Additional attribution");
    expect(() => thirdPartyNotices(report)).toThrow(
      "Missing license text for example",
    );
    writeFileSync(join(directory.path, "license"), "Permission notice");
    const notices = thirdPartyNotices(report);
    expect(notices).toContain("example@1.0.0 (MIT)");
    expect(notices).toContain("Permission notice");
    expect(notices).toContain("Additional attribution");
  });
});
