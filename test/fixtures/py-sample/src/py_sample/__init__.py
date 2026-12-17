def discounted(price: float, percent: float) -> float:
    """Price after a percentage discount."""
    return price - price * percent / 100
