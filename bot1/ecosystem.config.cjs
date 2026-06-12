//pm2 start ecosystem.config.cjs --watch
module.exports = {
  apps: [
    {
      name: "asterVolumeBot1",
      script: "main/index.js",
      watch: true,
      ignore_watch: [
        "data/tradeHistory.json",
        "data/status.json",
        "main/setup.json5",
      ],
    },
  ],
};
