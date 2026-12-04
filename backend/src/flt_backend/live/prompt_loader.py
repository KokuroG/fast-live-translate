"""TRANSLATOR.md 提示词模板解析与动态变量渲染模块。"""

from __future__ import annotations

import re
from pathlib import Path

from flt_backend.config import SUPPORTED_LANGUAGES

_LIVE_MARKER = "<!-- SECTION:LIVE_TRANSLATE -->"
_RESEARCH_MARKER = "<!-- SECTION:TERM_RESEARCH -->"


def parse_translator_sections(markdown_text: str) -> tuple[str, str]:
    """从 TRANSLATOR.md 内容中提取实时翻译提示词与后台术语研究提示词两个区块。

    参数:
        markdown_text: TRANSLATOR.md 的完整文本内容。

    返回:
        (live_template, research_template) 元组。
    """
    if _LIVE_MARKER in markdown_text and _RESEARCH_MARKER in markdown_text:
        after_live = markdown_text.split(_LIVE_MARKER, 1)[1]
        live_part, research_part = after_live.split(_RESEARCH_MARKER, 1)
        return live_part.strip(), research_part.strip()
    cleaned = markdown_text.strip()
    return cleaned, cleaned


def load_prompt_templates(translator_md_path: Path) -> tuple[str, str]:
    """从磁盘读取 TRANSLATOR.md 并解析两段提示词模板。

    参数:
        translator_md_path: TRANSLATOR.md 文件路径。

    返回:
        (live_template, research_template) 元组；文件缺失时返回内置兜底模板。
    """
    if translator_md_path.exists():
        text = translator_md_path.read_text(encoding="utf-8")
        return parse_translator_sections(text)
    fallback_live = (
        "仅输出目标语言（{{TARGET_LANGUAGE_NAME}} / {{TARGET_LANGUAGE_CODE}}）的自然流畅译文。\n"
        "当前识别主题：{{DETECTED_TOPIC}}\n"
        "参考术语表：\n{{GLOSSARY_BLOCK}}"
    )
    fallback_research = (
        "请结合近期字幕与现有术语表分析直播主题，并联网搜索未匹配的专有名词与人名，返回 JSON。"
    )
    return fallback_live, fallback_research


def render_live_system_instruction(
    template: str,
    target_language_code: str,
    detected_topic: str,
    glossary_block: str,
) -> str:
    """将目标语种、识别主题与当前术语表填充至实时听译系统提示词。

    参数:
        template: TRANSLATOR.md 中的实时翻译提示词模板。
        target_language_code: 目标语言代码（如 zh-CN、en、ja、ko、fr）。
        detected_topic: 后台识别的当前直播主题。
        glossary_block: 格式化后的激活术语文本块。

    返回:
        可直接传入 LiveConnectConfig.system_instruction 的完整提示词文本。
    """
    lang_name = SUPPORTED_LANGUAGES.get(target_language_code, target_language_code)
    topic_value = detected_topic.strip() or "通用直播内容"
    glossary_value = glossary_block.strip() or "（暂无指定术语）"

    rendered = (
        template.replace("{{TARGET_LANGUAGE_NAME}}", lang_name)
        .replace("{{TARGET_LANGUAGE_CODE}}", target_language_code)
        .replace("{{DETECTED_TOPIC}}", topic_value)
        .replace("{{GLOSSARY_BLOCK}}", glossary_value)
    )
    # 清理残留未替换占位符，保持提示词整洁
    return re.sub(r"\{\{[A-Z0-9_]+\}\}", "", rendered).strip()
