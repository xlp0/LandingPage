export function appEnvironment(profile) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TKN_')));
  if (profile) env.TKN_PROFILE_DIR = profile;
  return env;
}
