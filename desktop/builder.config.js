// What `npm run desktop:build` makes in release/: an installer for the current user and one portable file. Neither is
// signed and nothing is published from here.
// This file must not be called electron-builder.js: cmd looks for a command in the current folder first and takes .js for
// a program, so "electron-builder" would silently run this file in the script host of Windows.

module.exports = {
  // The shortcut of the installer and app.setAppUserModelId() must agree, or Windows shows no notifications.
  appId: "io.github.artik-hp.spark-ideas",
  copyright: "Artik-HP",
  directories: { output: "release", buildResources: "assets" },
  files: ["dist/**"],
  electronLanguages: ["ru", "en-US"],
  publish: null,
  win: {
    target: [{ target: "nsis", arch: ["x64"] }, { target: "portable", arch: ["x64"] }],
    icon: "assets/icon.ico",
    // Latin letters in file names: some archivers and antiviruses still stumble over others.
    executableName: "SparkIdeas"
  },
  nsis: {
    // For this person only, so no administrator rights are asked for.
    oneClick: true,
    perMachine: false,
    packElevateHelper: false,
    // Ideas outlive the program: removing them is a button in its settings.
    deleteAppDataOnUninstall: false,
    include: "installer.nsh",
    installerLanguages: ["ru_RU"],
    language: "1049",
    uninstallDisplayName: "${productName}",
    // Maps of changes for automatic updates, which there are none of.
    differentialPackage: false,
    artifactName: "Spark-Ideas-Setup-${version}.${ext}"
  },
  portable: {
    artifactName: "Spark-Ideas-Portable-${version}.${ext}",
    // A folder of its own for every start (whatever the description of this option says about false). In a common one the
    // second start would delete the files of the first, which is still running in the tray.
    unpackDirName: true
  },
  // The program runs its own code only: not as plain Node, not with somebody's flags, not from a changed archive.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false
  }
};
