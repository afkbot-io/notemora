"""Подсчёт запросов к изолированному тестовому движку."""

from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import Engine, event


@contextmanager
def capture_sql(engine: Engine) -> Iterator[list[str]]:
    """Слушает только тестовый движок и не записывает параметры запросов."""
    statements: list[str] = []

    def record(connection, cursor, statement, parameters, context, executemany):
        statements.append(" ".join(statement.split()))

    event.listen(engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", record)
