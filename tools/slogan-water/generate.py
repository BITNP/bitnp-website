from pathlib import Path
import re
import sys

source = Path(sys.argv[1]).read_text()
output = Path(sys.argv[2])
pressure = Path(__file__).with_name("pressure.js.in").read_text()

# 检查 Binaryen 生成的函数和地址，防止 C 代码改变内存布局后继续使用旧偏移。
field = source[source.index(" function $7(") : source.index(" function $8(")]
project = source[source.index(" function $10()") : source.index(" function $11()")]
for address in (
    1436808, 1436804, 5562896, 5820944, 11046416, 10788368,
    11304464, 11562512, 6917648, 7949876,
):
    if not re.search(rf"\b{address}\b", project):
        raise RuntimeError(f"压力内存布局已变化，请更新 pressure.js.in 的偏移（{address}）")
if "$10();" not in field or "$6_1 = 0 - $8(" not in field:
    raise RuntimeError("求解器入口已变化，请更新 JavaScript 压力调用")

body = source.split("var retasmFunc", 1)[0].replace(project, pressure)
body = body.replace("   $10();", "   projectPressure($6_1);")
body = "\n".join(line.rstrip() for line in body.splitlines()).strip("\n")
output.write_text(
    "// 由 tools/slogan-water/build.sh 生成。\n"
    f"export function createJavaScriptKernel() {{\n{body}\n  return asmFunc({{}});\n}}\n"
)
