"""学歌和修音共用的目标音色设置。原和声仍保留在分轨里。"""
from contextlib import contextmanager
from pathlib import Path


def options(cfg: dict, focus: bool | None = None) -> dict:
    enabled = cfg.get("voiceFocus", False) if focus is None else focus
    rate = float(cfg.get("indexRate", 0.3))
    if enabled and cfg.get("rvcIndex"):
        # 已有配方沿用原检索强度，新增角色可在修音页对同一句调节。
        rate = max(rate, min(0.95, max(0.75, float(cfg.get("focusRate", 0.75)))))
    return {**cfg, "voiceFocus": bool(enabled), "indexRate": rate if cfg.get("rvcIndex") else 0.0}


@contextmanager
def require_retrieval(index_path, enabled):
    """内置 Applio 读索引失败会打印后继续。只在独立的串行推理进程内核对实际检索。"""
    if not enabled or not index_path:
        yield
        return
    if not Path(index_path).is_file():
        raise RuntimeError("目标音色索引已丢失，请检查声音模型的 .index 文件")
    from rvc.infer.pipeline import Pipeline
    original = Pipeline._retrieve_speaker_embeddings
    used = False

    def checked(self, feats, index, vectors, rate):
        nonlocal used
        result = original(self, feats, index, vectors, rate)
        used = index.ntotal > 0 and rate > 0
        return result

    Pipeline._retrieve_speaker_embeddings = checked
    try:
        yield
        if not used:
            raise RuntimeError("未能使用目标音色索引，请检查 .index 是否匹配声音模型")
    finally:
        Pipeline._retrieve_speaker_embeddings = original
