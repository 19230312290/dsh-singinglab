"""学歌和修音共用的目标音色设置。原和声仍保留在分轨里。"""
from contextlib import contextmanager
from pathlib import Path

import numpy as np


def options(cfg: dict, focus: bool | None = None) -> dict:
    enabled = cfg.get("voiceFocus", False) if focus is None else focus
    rate = float(cfg.get("indexRate", 0.3))
    if enabled and cfg.get("rvcIndex"):
        # 已有配方沿用原检索强度，新增角色可在修音页对同一句调节。
        rate = max(rate, min(0.95, max(0.75, float(cfg.get("focusRate", 0.75)))))
    return {**cfg, "voiceFocus": bool(enabled), "indexRate": rate if cfg.get("rvcIndex") else 0.0}


class _NoNeighbors(Exception):
    """本批查询全部未命中，不能读取占位向量。"""


class _SafeNeighbors:
    """只在一次检索内修正异常距离。普通行交回 Applio 按原顺序计算。"""
    def __init__(self, index):
        self.index = index
        self.empty = []

    def __getattr__(self, name):
        return getattr(self.index, name)

    def search(self, query, k):
        scores, ids = self.index.search(query, k=k)
        valid = (ids >= 0) & (ids < self.index.ntotal) & np.isfinite(scores) & (scores >= 0)
        # Applio 用 (1 / 距离)² 归一化。零距离、极端量级和 FAISS 的 -1 占位需要先处理。
        ordinary = valid & (scores >= 1e-18) & (scores <= 1e18)
        rows = np.flatnonzero(~ordinary.all(axis=1))
        if not len(rows):
            return scores, ids
        if not valid.any():
            raise _NoNeighbors
        d = np.where(valid[rows], scores[rows], np.inf).astype(np.float64)
        nearest = d.min(axis=1, keepdims=True)
        empty = ~np.isfinite(nearest[:, 0])
        self.empty = rows[empty].tolist()
        exact = nearest[:, 0] == 0
        # 多个完全匹配项平分权重。其余行按最近距离缩放，避免上溢或下溢。
        d[exact] = np.where(d[exact] == 0, 1, np.inf)
        scaled = ~(empty | exact)
        d[scaled] = np.minimum(d[scaled] / nearest[scaled], 1e24)
        d[~valid[rows]] = np.inf
        # 整行没有结果时先给安全占位，混合后恢复该行原特征。
        d[empty, 0] = 1
        scores[rows] = d
        # 缺项复用本行有效 ID，不能读到无关的损坏向量（零权重乘 NaN 仍为 NaN）。
        padding = ids[rows, valid[rows].argmax(axis=1)]
        if empty.any():
            padding[empty] = ids[valid][0]
        ids[rows] = np.where(valid[rows], ids[rows], padding[:, None])
        return scores, ids


@contextmanager
def require_retrieval(index_path, enabled):
    """内置 Applio 读索引失败会打印后继续。只在独立的串行推理进程内核对实际检索。"""
    if not index_path:
        yield
        return
    if not Path(index_path).is_file():
        if enabled:
            raise RuntimeError("目标音色索引已丢失，请检查声音模型的 .index 文件")
        yield
        return
    from rvc.infer.pipeline import Pipeline
    original = Pipeline._retrieve_speaker_embeddings
    used = False

    def checked(self, feats, index, vectors, rate):
        nonlocal used
        if not index.ntotal or not rate:
            return feats
        safe = _SafeNeighbors(index)
        try:
            result = original(self, feats, safe, vectors, rate)
        except _NoNeighbors:
            return feats
        if safe.empty:
            result[:, safe.empty] = feats[:, safe.empty]
        used = True
        return result

    Pipeline._retrieve_speaker_embeddings = checked
    try:
        yield
        if enabled and not used:
            raise RuntimeError("未能使用目标音色索引，请检查 .index 是否匹配声音模型")
    finally:
        Pipeline._retrieve_speaker_embeddings = original
