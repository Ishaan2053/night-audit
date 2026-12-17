def discounted(price: float, percent: float) -> float:
    """Price after a percentage discount."""
    return price - price * percent / 100


def ships_free(total: float) -> bool:
    """Orders of 50 or more ship for free."""
    return total >= 50
