// For the pinned Emscripten build only. Replace the two runtime code generators
// with ordinary closures so the editor never needs CSP 'unsafe-eval'.
function bindMethod(name, types, receiver, invoke, target, async) {
  if (async) throw new Error("Asynchronous bindings are unsupported.");
  const first = types[1] !== null && receiver !== null ? 1 : 2;
  const stack = usesDestructorStack(types);
  return createNamedFunction(name, function (...args) {
    if (args.length !== types.length - 2) throwBindingError(`Wrong argument count for ${name}`);
    const cleanup = stack ? [] : null;
    const wire = [];
    for (let i = first; i < types.length; i++) {
      wire.push(types[i].toWireType(cleanup, i === 1 ? this : args[i - 2]));
    }
    const result = invoke(target, ...wire);
    if (cleanup) runDestructors(cleanup);
    else {
      for (let i = first; i < types.length; i++) {
        const dispose = types[i].destructorFunction;
        if (dispose) dispose(wire[i - first]);
      }
    }
    if (types[0].name !== "void") return types[0].fromWireType(result);
  });
}

function bindCall(count, ptr, kind) {
  const [result, ...types] = emval_lookupTypes(count, ptr);
  return emval_addMethodCaller((object, method, destructors, address) => {
    const args = types.map((type) => {
      const arg = type.readValueFromPointer(address);
      address += type.argPackAdvance;
      return arg;
    });
    const value = kind === 1 ? new method(...args) : method.call(object, ...args);
    if (!result.isVoid) return emval_returnValue(result, destructors, value);
  });
}

export function staticBindings(script) {
  const start = script.indexOf("function createJsInvoker(");
  const end = script.indexOf("var heap32VectorToArray=", start);
  const second = script.indexOf("var __emval_get_method_caller=", end);
  const finish = script.indexOf("var __emval_get_module_property=", second);
  if (start < 0 || end < start || second < end || finish < second) throw new Error("Unexpected Office runtime.");
  return script.slice(0, start) + bindMethod.toString().replace("function bindMethod(", "function craftInvokerFunction(") +
    script.slice(end, second) + `var __emval_get_method_caller=${bindCall};` + script.slice(finish);
}
