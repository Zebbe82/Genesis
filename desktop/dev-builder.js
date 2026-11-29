const { build, version } = require("./package.json");

module.exports = {
  ...build,
  appId: "app.lotto.desktop.dev",
  productName: "Genesis Dev",
  directories: { ...build.directories, output: "dist/dev" },
  extraMetadata: {
    name: "lotto-desktop-dev",
    version: `${version}-dev.1`,
    genesisEdition: "dev",
  },
};
