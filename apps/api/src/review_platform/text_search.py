"""Общий поиск по тексту обсуждений и личной очереди."""

from sqlalchemy import func

UPPER_CYRILLIC = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"


def search_text(column, pattern: str):
    """Поиск по кириллице остаётся регистронезависимым при LC_COLLATE=C."""
    return func.translate(column, UPPER_CYRILLIC, UPPER_CYRILLIC.lower()).ilike(pattern)


def search_pattern(search: str) -> str:
    """Экранирует специальные символы SQL LIKE."""
    return "%" + search.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
