const args = process.argv.slice(2);
if (args[0] === "--version") console.log("qoder-fixture-1");
else if (args.join(" ") === "status -o json")
  console.log(
    JSON.stringify({
      logged_in: true,
      email: "never-upload@example.invalid",
      username: "never-upload-name",
      token: "SHOULD_NOT_SURVIVE",
      account_type: "user",
    }),
  );
else if (args.length === 1 && args[0] === "--acp")
  await import("./acp-provider.mjs");
else process.exit(3);
