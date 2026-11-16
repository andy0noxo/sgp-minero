import math
import re


class RutValidationError(ValueError):
    pass


def normalize_rut(value):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        raise RutValidationError("El RUT es obligatorio.")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    raw_str = str(value).strip()
    if re.fullmatch(r"\d+\.0", raw_str):
        raw_str = raw_str[:-2]
    normalized = re.sub(r"[\s.-]", "", raw_str).upper()
    if not re.fullmatch(r"\d{7,8}[0-9K]", normalized):
        raise RutValidationError("El formato del RUT no es válido.")
    return f"{normalized[:-1]}-{normalized[-1]}"


def compute_rut_dv(digits):
    """Calcula el dígito verificador chileno oficial mediante Módulo 11."""
    total = 0
    multiplier = 2
    for digit in reversed(str(digits)):
        total += int(digit) * multiplier
        multiplier = 2 if multiplier == 7 else multiplier + 1
    remainder = 11 - (total % 11)
    return "K" if remainder == 10 else "0" if remainder == 11 else str(remainder)


def suggest_rut_correction(value):
    """Retorna el RUT con su DV esperado si el cuerpo numérico es válido."""
    try:
        normalized = normalize_rut(value)
    except RutValidationError:
        return None
    digits = normalized.replace("-", "")[:-1]
    expected = compute_rut_dv(digits)
    return f"{digits}-{expected}"


def is_valid_rut(value):
    try:
        normalized = normalize_rut(value)
    except RutValidationError:
        return False
    digits, verifier = normalized.replace("-", "")[:-1], normalized[-1]
    return verifier == compute_rut_dv(digits)


def validate_rut(value):
    normalized = normalize_rut(value)
    digits, verifier = normalized.replace("-", "")[:-1], normalized[-1]
    expected = compute_rut_dv(digits)
    if verifier != expected:
        raise RutValidationError(
            f"El dígito verificador del RUT no es válido "
            f"(ingresado: -{verifier}, esperado según Módulo 11: -{expected})."
        )
    return normalized
