"""Maps changed lines to the functions and methods that contain them.

Usage: python py_changed_functions.py <input.json>

The input is a list of {"path", "ranges": [{"start", "end"}]} with paths relative to the
current directory. Prints a list of {"path", "functions": [{"name", "start", "end"}]}, where
the name is the one mutmut uses: `pkg.mod.x_func` or `pkg.mod.xǁClassǁmethod`.

Like mutmut, it looks only at functions of the module and methods of its classes. Code in a
nested function belongs to the outer one.
"""

import ast
import json
import sys
from pathlib import Path, PurePosixPath

FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)


def module_name(path):
    parts = list(PurePosixPath(path).with_suffix("").parts)
    if parts[0] == "src":
        parts = parts[1:]
    if len(parts) > 1 and parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join(parts)


def functions_in(tree):
    for node in tree.body:
        if isinstance(node, FUNCTION):
            yield f"x_{node.name}", node
        elif isinstance(node, ast.ClassDef):
            for member in node.body:
                if isinstance(member, FUNCTION):
                    yield f"xǁ{node.name}ǁ{member.name}", member


def changed_functions(path, ranges):
    module = module_name(path)
    found = []
    # Bytes, so that ast honours the encoding that the file declares.
    for name, node in functions_in(ast.parse(Path(path).read_bytes(), filename=path)):
        start = min([node.lineno, *(decorator.lineno for decorator in node.decorator_list)])
        if any(changed["start"] <= node.end_lineno and changed["end"] >= start for changed in ranges):
            found.append({"name": f"{module}.{name}", "start": start, "end": node.end_lineno})
    return found


def main():
    files = json.loads(Path(sys.argv[1]).read_text("utf-8"))
    result = [{"path": file["path"], "functions": changed_functions(file["path"], file["ranges"])} for file in files]
    print(json.dumps(result))


if __name__ == "__main__":
    main()
