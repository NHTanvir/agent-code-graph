# Why are references name-based and when are they wrong?

A reference is a name that appears in call position or as a type, found by the language's `tags.scm` query. `find_references helper` returns every `helper(...)` in every file, whether or not it is the `helper` you mean.

It is wrong when two symbols share a name (two classes with an `add` method), when a name is shadowed by a local variable, and when code calls through an alias or dynamic dispatch. `impact` inherits this: it walks callers by name.

It is right often enough to find the places worth reading, and it needs no build step, type checker or language server. If you need resolved calls, use a tool with a real resolver.
