class ClaimValidationError(ValueError):
    pass


def validate_claims(
    claims: dict[str, object],
    *,
    now: int,
    expected_aud: str,
    leeway_sec: int = 0,
) -> None:
    exp = claims.get("exp")
    if isinstance(exp, int) and now >= exp:
        raise ClaimValidationError("token expired")
    nbf = claims.get("nbf")
    if isinstance(nbf, int) and now < nbf:
        raise ClaimValidationError("token not yet valid")
    aud = claims.get("aud")
    if aud != expected_aud:
        raise ClaimValidationError("audience mismatch")
