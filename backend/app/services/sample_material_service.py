"""V4.1 内置示例资料《水的三态变化》（小学科学水平）。

用途：
1. 体验账号预置一份「已就绪」的示例学习集（打开就能闭卷作答）；
2. 前端导入页「用示例资料试一试」上传的就是同一份讲义 + 配套答案（frontend/src/services/onboarding/sampleMaterial.ts，
   tests/test_v41_demo_login.py 会核对两边文字一致）。

讲义 + 「问 / 答 / 采分点」配套答案走确定性解析（轨道 A），不消耗 AI 额度。
"""

from __future__ import annotations

from app.models.study import ExtractedQuestion
from app.services import anchor_service, qa_parser_service

SAMPLE_TITLE = "示例：水的三态变化"
SAMPLE_MATERIAL_FILENAME = "水的三态变化.md"
SAMPLE_ANSWER_FILENAME = "水的三态变化-配套答案.md"

SAMPLE_MATERIAL = """# 水的三态变化

水是我们身边最常见的物质。它有三种样子，叫作水的三种状态：固态、液态和气态。

**固态的水**就是冰。冰有固定的形状，摸起来又硬又冷。在通常的大气压下，水在 0℃ 时会结成冰，这个过程叫作**凝固**；冰受热后又会变回水，这个过程叫作**熔化**。

**液态的水**就是我们每天喝的水。它没有固定的形状，倒进什么容器，就变成什么形状，但它的多少（体积）基本不变。

**气态的水**叫作水蒸气。水蒸气看不见、摸不着，会散开充满整个空间。水变成水蒸气的过程叫作**汽化**。汽化有两种方式：一种是**蒸发**，在任何温度下都会悄悄发生，只在水的表面进行，比如湿衣服慢慢晾干；另一种是**沸腾**，在通常的大气压下，水加热到 100℃ 时，水的内部和表面同时剧烈地变成水蒸气。

水蒸气遇冷又会变回小水滴，这叫作**液化**。冬天对着镜子哈气，镜子上出现的“雾”，就是水蒸气液化成的小水滴。烧开水时壶嘴冒出的“白气”也不是水蒸气，而是水蒸气遇冷液化成的小水滴。

冰还可以不经过液态，直接变成水蒸气，这叫作**升华**，比如冬天冻硬的湿衣服也能慢慢变干；水蒸气直接变成冰，叫作**凝华**，草叶上的霜就是这样形成的。

水在三种状态之间变来变去，靠的是**吸热或放热**：熔化、汽化、升华要吸热；凝固、液化、凝华要放热。地球上的水就这样在海洋、天空和陆地之间不停地循环，形成了云、雨、雪和霜。
"""

SAMPLE_ANSWER = """问：水有哪三种状态？各举一个例子。
答：固态、液态和气态。固态的水是冰，液态的水是我们喝的水，气态的水是水蒸气。
采分点：
- 固态，比如冰
- 液态，比如喝的水
- 气态，比如水蒸气

问：蒸发和沸腾有什么不同？
答：蒸发在任何温度下都会发生，只在水的表面进行；沸腾要把水加热到 100℃（通常的大气压下），水的内部和表面同时剧烈地变成水蒸气。
采分点：
- 蒸发在任何温度下都会发生
- 蒸发只在水的表面进行
- 沸腾在 100℃ 时发生，内部和表面同时变成水蒸气

问：烧开水时壶嘴冒出的“白气”是水蒸气吗？为什么？
答：不是。水蒸气看不见，“白气”是水蒸气遇冷液化成的小水滴。
采分点：
- 不是水蒸气
- 水蒸气看不见
- 是水蒸气遇冷液化成的小水滴

问：哪些状态变化要吸热？哪些要放热？
答：熔化、汽化、升华要吸热；凝固、液化、凝华要放热。
采分点：
- 熔化、汽化、升华要吸热
- 凝固、液化、凝华要放热
"""


def is_sample_upload(material: bytes, answer: bytes | None) -> bool:
    """导入的两份文件是否就是内置示例（按字节比对，文件名不参与）。"""
    return (
        answer is not None
        and material == SAMPLE_MATERIAL.encode("utf-8")
        and answer == SAMPLE_ANSWER.encode("utf-8")
    )


def build_sample_questions() -> list[ExtractedQuestion]:
    """用与导入同一个确定性解析器拆出示例题，并把原文锚点对齐到讲义原句。"""
    questions = qa_parser_service.parse_qa_document(SAMPLE_ANSWER)
    for q in questions:
        if not q.source_anchor or q.source_anchor not in SAMPLE_MATERIAL:
            q.source_anchor = anchor_service.best_anchor(SAMPLE_MATERIAL, q.standard_answer)
    return questions
