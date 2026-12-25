/** Never forward GitHub App secrets or the encryption key to agents. */
export function childEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(GITHUB_CLIENT_SECRET|TACIT_GITHUB_KEY|GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/i.test(
        key,
      )
    )
      delete env[key];
  }
  return env;
}
