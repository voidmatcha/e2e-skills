import base from "../playwright.config.mjs";

export default { ...base, testDir: ".", webServer: { ...base.webServer, cwd: ".." } };
