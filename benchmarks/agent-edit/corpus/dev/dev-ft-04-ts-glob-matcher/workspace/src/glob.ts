export function globToRegExp(pattern: string): RegExp {
  const regexStr = pattern.replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${regexStr}$`);
}

export function matchGlob(pattern: string, path: string): boolean {
  return globToRegExp(pattern).test(path);
}
