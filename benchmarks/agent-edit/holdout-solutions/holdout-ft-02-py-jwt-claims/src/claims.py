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
    if isinstance(exp, int) and now > exp + leeway_sec:
        raise ClaimValidationError("token expired")
    nbf = claims.get("nbf")
    if isinstance(nbf, int) and now + leeway_sec < nbf:
        raise ClaimValidationError("token not yet valid")
    aud = claims.get("aud")
    if isinstance(aud, list):
        valid_aud = expected_aud in aud
    else:
        valid_aud = aud == expected_aud
    if not valid_aud:
        raise ClaimValidationError("audience mismatch")
