"""Проверки направления зависимостей без загрузки прикладных модулей."""

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
API = ROOT / "apps/api/src/review_platform"


def imports(path: Path, package: str = "review_platform") -> set[str]:
    """Учитывает абсолютные, относительные и локальные импорты."""
    names = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        if isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if node.level:
                module = package + "." + module
            names.add(module)
            names.update(module.rstrip(".") + "." + alias.name for alias in node.names)
    return names


def test_contracts_and_models_are_transport_independent():
    """Входные контракты не должны обращаться к БД или зависеть от роутеров."""
    for path in API.glob("*schemas.py"):
        for name in imports(path):
            assert name.split(".")[0] not in {"fastapi", "sqlalchemy", "starlette"}, (path, name)
            if name.startswith("review_platform."):
                assert name.split(".")[1] in {"roles", "schemas"}, (path, name)
    assert not any(name.startswith(("fastapi", "starlette")) for name in imports(API / "models.py"))


def test_mcp_stays_a_standalone_client():
    """Устанавливаемый MCP обращается к API только по протоколу."""
    for path in (ROOT / "packages/mcp/src").rglob("*.py"):
        assert not any(
            name.startswith(("review_platform", "sqlalchemy"))
            for name in imports(path, "review_mcp")
        )


def test_publication_has_no_sandbox_handlers():
    """Публикация не должна монтировать маршруты выдачи недоверенного HTML."""
    tree = ast.parse((API / "site_routes.py").read_text())
    assert not any(
        isinstance(node, ast.Name)
        and node.id in {"HTMLResponse", "preview_router", "SiteSandboxMiddleware"}
        for node in ast.walk(tree)
    )


def test_sandbox_routes_delegate_asset_rendering():
    """HTTP-слой проверяет доступ, преобразование файлов не зависит от сессий пользователя."""
    tree = ast.parse((API / "site_sandbox.py").read_text())
    forbidden = {"RUNTIME", "MIME_OVERRIDES", "SandboxStyles", "SandboxDocument"}
    assert not {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)} & forbidden
    for name in imports(API / "site_assets.py"):
        assert not name.startswith(("review_platform.auth", "review_platform.site_sandbox"))


def module_graph() -> dict[str, set[str]]:
    """Учитывает отложенные импорты и записи вида from . import module."""
    files = {path.stem: path for path in API.glob("*.py")}
    return {
        module: {
            name.split(".")[1]
            for name in imports(path)
            if name.startswith("review_platform.") and name.split(".")[1] in files
        }
        for module, path in files.items()
    }


def test_api_is_acyclic():
    """Цикл нельзя скрыть переносом импорта внутрь обработчика."""
    from graphlib import TopologicalSorter

    tuple(TopologicalSorter(module_graph()).static_order())


def test_only_application_assembles_routers():
    """Маршруты подключает приложение, общие политики живут вне маршрутов."""
    graph = module_graph()
    endpoints = {name for name in graph if name.endswith("_routes")} | {
        "site_folders",
        "site_sandbox",
    }
    assert not [
        (source, target)
        for source, deps in graph.items()
        if source != "app"
        for target in deps & (endpoints | {"app", "cli"})
    ]


def test_runtime_has_no_fixed_project_identifiers():
    """В исполняемом коде проект выбирают из запроса, а не из UUID конкретной установки."""
    import re

    identifier = re.compile(r"\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b", re.I)
    for folder in (
        API,
        ROOT / "apps/web/src",
        ROOT / "packages/mcp/src",
        ROOT / "packages/sdk/src",
    ):
        for path in folder.rglob("*"):
            if path.suffix in {".ts", ".tsx", ".py"}:
                assert not identifier.search(path.read_text(encoding="utf-8")), path


def test_html_rewriting_branch_budget():
    """Ограничивает число развилок одной операции преобразования недоверенного HTML."""
    tree = ast.parse((API / "site_documents.py").read_text())
    for func in ast.walk(tree):
        if isinstance(func, ast.FunctionDef):
            branches = sum(
                isinstance(node, (ast.If, ast.IfExp, ast.For, ast.While, ast.ExceptHandler))
                for node in ast.walk(func)
            )
            assert branches <= 12, (func.name, branches)


def test_server_branch_budget():
    """Ограничивает сложность ветвлений API и автономного MCP с учётом логических связок."""
    decisions = (
        ast.If,
        ast.IfExp,
        ast.For,
        ast.AsyncFor,
        ast.While,
        ast.ExceptHandler,
        ast.comprehension,
        ast.match_case,
    )
    violations = []
    for root in (API, ROOT / "packages/mcp/src"):
        for path in root.rglob("*.py"):
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for fn in ast.walk(tree):
                if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                count = sum(
                    len(node.values) - 1
                    if isinstance(node, ast.BoolOp)
                    else int(isinstance(node, decisions))
                    for node in ast.walk(fn)
                )
                if count > 20:
                    violations.append((path.name, fn.name, count))
    assert not violations
