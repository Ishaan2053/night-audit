"""Lists the mutants that mutmut would create in the given functions, without running a test.

Usage: python py_list_mutants.py <input.json>

The input is the output of py_changed_functions.py. Run it where `mutmut run` will run, with the
same configuration. Prints a list of {"file", "function", "name", "start", "end", "replacement"}.

mutmut has no command for this, so this uses its internals. Its version is pinned for that
reason (MUTMUT_VERSION in src/adapters/mutmut.ts).
"""

import difflib
import json
import sys
from pathlib import Path

from mutmut.mutation.file_mutation import mutate_file_contents
from mutmut.utils.format_utils import get_mutant_name


def replacement(mutated, name):
    """The lines of the mutant that differ from the original function."""
    lines = mutated.code.splitlines()

    def source(function):
        span = mutated.line_span_by_function_name[function]
        # The generated functions differ in their name too.
        return [line.replace(function, "", 1).strip() for line in lines[span.start - 1 : span.end]]

    original = source(name.rpartition("__mutmut_")[0] + "__mutmut_orig")
    diff = difflib.ndiff(original, source(name))
    return "\n".join(line[2:] for line in diff if line.startswith("+ "))


def list_mutants(path, functions):
    mutated = mutate_file_contents(path, Path(path).read_text("utf-8"))
    for name, span in mutated.source_span_by_mutant_name.items():
        full_name = get_mutant_name(Path(path), name)
        function = full_name.rpartition("__mutmut_")[0]
        if function in functions:
            yield {
                "file": path,
                "function": function,
                "name": full_name,
                "start": span.start_line,
                "end": span.end_line,
                "replacement": replacement(mutated, name),
            }


def main():
    files = json.loads(Path(sys.argv[1]).read_text("utf-8"))
    mutants = []
    for file in files:
        functions = {function["name"] for function in file["functions"]}
        if functions:
            mutants.extend(list_mutants(file["path"], functions))
    print(json.dumps(mutants))


if __name__ == "__main__":
    main()
