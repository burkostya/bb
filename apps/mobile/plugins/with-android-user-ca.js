const { mkdir, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const resourceName = "bb_network_security_config";
const resourceReference = `@xml/${resourceName}`;

const networkSecurityConfig = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors>
            <certificates src="system" />
            <certificates src="user" />
        </trust-anchors>
    </base-config>
</network-security-config>
`;

module.exports = function withAndroidUserCa(config) {
  return withAndroidManifest(config, async (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(
      mod.modResults,
    );
    const existing = application.$["android:networkSecurityConfig"];
    if (existing !== undefined && existing !== resourceReference) {
      throw new Error(
        `Not replacing existing Android network policy: ${existing}`,
      );
    }

    const directory = join(
      mod.modRequest.platformProjectRoot,
      "app/src/main/res/xml",
    );
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, `${resourceName}.xml`),
      networkSecurityConfig,
    );
    application.$["android:networkSecurityConfig"] = resourceReference;
    return mod;
  });
};
