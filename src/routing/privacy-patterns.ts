export interface SecretPatternRule {
  readonly code: "private_key_match" | "secret_token_match" | "home_path_match";
  readonly consultantCode:
    "private_key_material" | "secret_token_literal" | "host_secret_path";
  readonly regex: RegExp;
}

export const SHARED_PRIVACY_PATTERNS: readonly SecretPatternRule[] =
  Object.freeze([
    {
      code: "private_key_match",
      consultantCode: "private_key_material",
      regex: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY(?:\s+BLOCK)?-----/,
    },
    {
      code: "secret_token_match",
      consultantCode: "secret_token_literal",
      regex:
        /(?:(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b|\b(?:glpat-[A-Za-z0-9_-]{16,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+|xox[baprs]-[A-Za-z0-9-]+|npm_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|usb_(?:ak1|pat1|oat1)_\S+)\b)/,
    },
    {
      code: "home_path_match",
      consultantCode: "host_secret_path",
      regex:
        /(?:~\/(?:\.ssh|\.aws|\.npmrc|\.netrc|\.kube\/config)|\/(?:Users|home)\/[^\s/\\"'`),;:?\]}>]+|(?<![\w.])\/root(?:\/|$|[^\w-])|[A-Za-z]:\\{1,2}Users\\{1,2}[^\s/\\"'`),;:?\]}>]+|(?<![\w.?])\.(?:env(?:rc|\.[\w-]+)?|npmrc|netrc|kube\/config)\b|\bid_rsa\b|\bid_ed25519\b)/i,
    },
  ]);

export function matchesHomeDirectory(
  text: string,
  homeDirectory: string | undefined,
): boolean {
  if (homeDirectory === undefined) return false;
  const trimmed = homeDirectory.trim().replace(/[\\/]+$/, "");
  if (trimmed.length <= 1) return false;
  return text.toLowerCase().includes(trimmed.toLowerCase());
}
