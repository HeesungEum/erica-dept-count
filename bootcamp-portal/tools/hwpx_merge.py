#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hwpx_merge.py — 한글(hwpx) 파일 여러 개를 파일명 순서대로 하나의 hwpx로 합칩니다.

사용법
    python hwpx_merge.py 합본_20261223-1530 -o 사업계획서_합본.hwpx
    python hwpx_merge.py 0010_a.hwpx 0020_b.hwpx -o out.hwpx
    python hwpx_merge.py 합본_폴더 --dry-run          # 합치지 않고 순서만 확인

  * 폴더를 주면 그 안의 .hwpx 파일을 파일명 순(0010_, 0020_ … 번호순)으로 합칩니다.
    (포털의 '목차순서 합본 패키지' 폴더를 그대로 지정하면 됩니다)
  * 필요한 것: Python 3.8 이상 (추가 설치 없음)

동작 방식
  1. 첫 번째 파일을 바탕(base)으로 삼습니다. 첫 파일의 쪽 설정·머리말·꼬리말이 유지됩니다.
  2. 나머지 파일은 각각 새 '구역(section)'으로 이어 붙입니다 → 파일마다 새 쪽에서 시작하고,
     각 파일의 쪽 설정·머리말·꼬리말도 그대로 따라옵니다. 쪽 번호는 이어집니다.
  3. 파일마다 따로 쌓인 서식(글자·문단·표 테두리·스타일·글꼴·번호 모양)과 그림은
     **내용이 같으면 재사용하고, 다르면 번호를 새로 매겨** 추가합니다. 그래서 서식이 뒤섞이지 않습니다.
  4. 합친 뒤 내부 참조(서식 번호, 그림)가 모두 맞는지 자체 검사합니다.

한계
  * .hwp(구버전), PDF, 엑셀 등은 합치지 않고 건너뛰며 목록으로 알려 줍니다.
  * 암호가 걸린 문서는 처리할 수 없습니다.
  * 합친 파일은 반드시 한글에서 열어 확인하세요. 목차·상호참조·각주 번호는 한글에서 갱신해야 할 수 있습니다.
  * 원본 파일은 수정하지 않습니다.
"""
import argparse
import hashlib
import os
import re
import sys
import zipfile
from datetime import datetime
from xml.etree import ElementTree as ET

# ───────────────────────── 헤더 정의 종류 ─────────────────────────
# (종류, 정의 정규식, 컨테이너 태그, 개수 속성)
DEF_TYPES = [
    ('borderFill', r'<hh:borderFill id="(\d+)"[^>]*?(?:/>|>.*?</hh:borderFill>)', 'hh:borderFills'),
    ('tabPr',      r'<hh:tabPr id="(\d+)"[^>]*?(?:/>|>.*?</hh:tabPr>)',           'hh:tabProperties'),
    ('charPr',     r'<hh:charPr id="(\d+)"[^>]*?(?:/>|>.*?</hh:charPr>)',         'hh:charProperties'),
    ('numbering',  r'<hh:numbering id="(\d+)"[^>]*?(?:/>|>.*?</hh:numbering>)',   'hh:numberings'),
    ('bullet',     r'<hh:bullet id="(\d+)"[^>]*?(?:/>|>.*?</hh:bullet>)',         'hh:bullets'),
    ('paraPr',     r'<hh:paraPr id="(\d+)"[^>]*?(?:/>|>.*?</hh:paraPr>)',         'hh:paraProperties'),
    ('style',      r'<hh:style id="(\d+)"[^>]*?(?:/>|>.*?</hh:style>)',           'hh:styles'),
]
DEF_RE = {k: re.compile(rx, re.S) for k, rx, _ in DEF_TYPES}
DEF_CONTAINER = {k: c for k, _, c in DEF_TYPES}
LANGS = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER']
FONTREF_ATTR = {'hangul': 'HANGUL', 'latin': 'LATIN', 'hanja': 'HANJA', 'japanese': 'JAPANESE',
                'other': 'OTHER', 'symbol': 'SYMBOL', 'user': 'USER'}
FONTFACE_RE = re.compile(r'<hh:fontface lang="(\w+)" fontCnt="(\d+)">(.*?)</hh:fontface>', re.S)
FONT_RE = re.compile(r'<hh:font id="(\d+)"[^>]*?(?:/>|>.*?</hh:font>)', re.S)
NO_REF = 4294967295  # '없음'을 뜻하는 값


class MergeError(Exception):
    pass


def strip_id(snippet):
    return re.sub(r' id="\d+"', '', snippet, count=1)


def remap_attr(s, attr, m):
    """attr="숫자" 값을 매핑표 m(int→int)으로 바꿉니다. 표에 없으면 그대로."""
    def fn(mo):
        v = int(mo.group(1))
        return '%s="%d"' % (attr, m.get(v, v))
    return re.sub(r'(?<![A-Za-z])' + attr + r'="(\d+)"', fn, s)


def remap_str_attr(s, attr, m):
    def fn(mo):
        return '%s="%s"' % (attr, m.get(mo.group(1), mo.group(1)))
    return re.sub(r'(?<![A-Za-z])' + attr + r'="([^"]*)"', fn, s)


# ───────────────────────── 문서 읽기 ─────────────────────────
class Doc:
    """hwpx 하나 (zip)"""

    def __init__(self, path):
        self.path = path
        self.name = os.path.basename(path)
        try:
            self.zf = zipfile.ZipFile(path)
        except zipfile.BadZipFile:
            raise MergeError('hwpx(zip) 형식이 아닙니다 (.hwp 구버전이거나 손상된 파일)')
        names = self.zf.namelist()
        if 'Contents/content.hpf' not in names or 'Contents/header.xml' not in names:
            raise MergeError('hwpx 구조가 아닙니다 (Contents/content.hpf 없음)')
        if any(n.startswith('Contents/') and n.endswith('.xml') and 'encrypt' in n.lower() for n in names) or \
                'META-INF/manifest.xml' in names and b'encryption-data' in self.zf.read('META-INF/manifest.xml'):
            raise MergeError('암호가 설정된 문서는 합칠 수 없습니다')
        self.hpf = self.text('Contents/content.hpf')
        self.header = self.text('Contents/header.xml')
        self.manifest = {}  # id -> (href, media)
        for mo in re.finditer(r'<opf:item ([^>]*?)/>', self.hpf):
            a = dict(re.findall(r'([\w:]+)="([^"]*)"', mo.group(1)))
            if 'id' in a and 'href' in a:
                self.manifest[a['id']] = (a['href'], a.get('media-type', ''))
        spine = re.findall(r'<opf:itemref idref="([^"]+)"', self.hpf)
        self.sections = [self.manifest[i][0] for i in spine
                         if i in self.manifest and re.search(r'section\d+\.xml$', self.manifest[i][0])]
        if not self.sections:
            self.sections = sorted([n for n in names if re.search(r'Contents/section\d+\.xml$', n)],
                                   key=lambda n: int(re.search(r'(\d+)\.xml$', n).group(1)))
        if not self.sections:
            raise MergeError('본문(section) 파일이 없습니다')
        self.bins = [(i, h, m) for i, (h, m) in self.manifest.items() if h.startswith('BinData/')]

    def text(self, name):
        return self.zf.read(name).decode('utf-8')

    def read(self, name):
        return self.zf.read(name)


# ───────────────────────── 합본(바탕) 상태 ─────────────────────────
class Merged:
    def __init__(self, base):
        self.base = base
        self.header = base.header
        self.sections = []  # (이름, 바이트)
        self.extra_files = []  # (경로, 바이트)
        self.manifest_items = []  # 새 opf:item 문자열
        self.spine_items = []
        # 정의 색인
        self.keys = {k: {} for k in DEF_RE}      # 종류 -> {정규화문자열: id}
        self.next_id = {}
        self.appended = {k: [] for k in DEF_RE}  # 종류 -> [snippet]
        for k, rx in DEF_RE.items():
            ids = []
            for mo in rx.finditer(self.header):
                i = int(mo.group(1))
                ids.append(i)
                self.keys[k].setdefault(strip_id(mo.group(0)), i)
            self.next_id[k] = (max(ids) + 1) if ids else 0
        self.style_by_name = {}
        for mo in DEF_RE['style'].finditer(self.header):
            nm = re.search(r' name="([^"]*)"', mo.group(0))
            if nm:
                self.style_by_name.setdefault(nm.group(1), int(mo.group(1)))
        # 글꼴: 언어 -> {정규화: id}
        self.font_keys = {l: {} for l in LANGS}
        self.font_next = {l: 0 for l in LANGS}
        self.font_appended = {l: [] for l in LANGS}
        for mo in FONTFACE_RE.finditer(self.header):
            lang = mo.group(1)
            ids = []
            for fm in FONT_RE.finditer(mo.group(3)):
                i = int(fm.group(1))
                ids.append(i)
                self.font_keys[lang].setdefault(strip_id(fm.group(0)), i)
            self.font_next[lang] = (max(ids) + 1) if ids else 0
        # 그림
        self.bin_ids = set(base.manifest.keys())
        self.bin_hash = {}
        for i, h, m in base.bins:
            try:
                self.bin_hash.setdefault(hashlib.sha1(base.read(h)).hexdigest(), i)
            except KeyError:
                pass
        nums = [int(x) for x in (re.sub(r'\D', '', i) or '0' for i in self.bin_ids)]
        self.bin_counter = max(nums + [0]) + 1
        self.base_sections = len(base.sections)

    # ----- 그림 -----
    def merge_bins(self, doc, stats):
        bmap = {}
        for i, href, media in doc.bins:
            try:
                data = doc.read(href)
            except KeyError:
                continue
            h = hashlib.sha1(data).hexdigest()
            if h in self.bin_hash:
                bmap[i] = self.bin_hash[h]
                stats['image_reused'] += 1
                continue
            while ('image%d' % self.bin_counter) in self.bin_ids:
                self.bin_counter += 1
            nid = 'image%d' % self.bin_counter
            self.bin_counter += 1
            ext = os.path.splitext(href)[1]
            nhref = 'BinData/%s%s' % (nid, ext)
            self.bin_ids.add(nid)
            self.bin_hash[h] = nid
            self.extra_files.append((nhref, data))
            self.manifest_items.append('<opf:item id="%s" href="%s" media-type="%s" isEmbeded="1"/>' % (nid, nhref, media))
            bmap[i] = nid
            stats['image_new'] += 1
        return bmap

    # ----- 헤더 정의 -----
    def merge_defs(self, doc, bmap, stats):
        src = doc.header
        maps = {k: {} for k in DEF_RE}
        fmap = {l: {} for l in LANGS}

        def rebin(s):
            return remap_str_attr(s, 'binaryItemIDRef', bmap) if bmap else s

        # 글꼴
        for mo in FONTFACE_RE.finditer(src):
            lang = mo.group(1)
            if lang not in self.font_keys:
                continue
            for fm in FONT_RE.finditer(mo.group(3)):
                sid = int(fm.group(1))
                key = strip_id(fm.group(0))
                if key in self.font_keys[lang]:
                    fmap[lang][sid] = self.font_keys[lang][key]
                else:
                    nid = self.font_next[lang]
                    self.font_next[lang] += 1
                    self.font_keys[lang][key] = nid
                    self.font_appended[lang].append(re.sub(r' id="\d+"', ' id="%d"' % nid, fm.group(0), 1))
                    fmap[lang][sid] = nid
                    stats['font'] += 1

        def add(kind, sid, snippet):
            key = strip_id(snippet)
            if key in self.keys[kind]:
                maps[kind][sid] = self.keys[kind][key]
                return
            nid = self.next_id[kind]
            self.next_id[kind] += 1
            self.keys[kind][key] = nid
            self.appended[kind].append(re.sub(r' id="\d+"', ' id="%d"' % nid, snippet, count=1))
            maps[kind][sid] = nid
            stats[kind] += 1

        def items(kind):
            return [(int(m.group(1)), m.group(0)) for m in DEF_RE[kind].finditer(src)]

        for sid, sn in items('borderFill'):
            add('borderFill', sid, rebin(sn))
        for sid, sn in items('tabPr'):
            add('tabPr', sid, sn)
        for sid, sn in items('charPr'):
            sn = remap_attr(sn, 'borderFillIDRef', maps['borderFill'])

            def fr(mo):
                def one(am):
                    lang = FONTREF_ATTR[am.group(1)]
                    v = int(am.group(2))
                    return '%s="%d"' % (am.group(1), fmap[lang].get(v, v))
                return '<hh:fontRef ' + re.sub(r'(\w+)="(\d+)"', one, mo.group(1)) + '/>'
            sn = re.sub(r'<hh:fontRef ([^>]*)/>', fr, sn)
            add('charPr', sid, sn)
        for kind in ('numbering', 'bullet'):
            for sid, sn in items(kind):
                add(kind, sid, remap_attr(sn, 'charPrIDRef', maps['charPr']))
        for sid, sn in items('paraPr'):
            sn = remap_attr(sn, 'tabPrIDRef', maps['tabPr'])
            sn = remap_attr(sn, 'borderFillIDRef', maps['borderFill'])

            def hd(mo):
                typ, ref = mo.group(1), int(mo.group(2))
                m = maps['bullet'] if typ == 'BULLET' else maps['numbering'] if typ in ('NUMBER', 'OUTLINE') else {}
                return '<hh:heading type="%s" idRef="%d"' % (typ, m.get(ref, ref))
            sn = re.sub(r'<hh:heading type="(\w+)" idRef="(\d+)"', hd, sn)
            add('paraPr', sid, sn)
        # 스타일: 이름이 같으면 기존 것을 재사용, 없으면 추가
        pending = []
        for sid, sn in items('style'):
            nm = re.search(r' name="([^"]*)"', sn)
            name = nm.group(1) if nm else None
            if name is not None and name in self.style_by_name:
                maps['style'][sid] = self.style_by_name[name]
            else:
                nid = self.next_id['style']
                self.next_id['style'] += 1
                if name is not None:
                    self.style_by_name[name] = nid
                maps['style'][sid] = nid
                pending.append((nid, sn))
                stats['style'] += 1
        for nid, sn in pending:
            sn = remap_attr(sn, 'paraPrIDRef', maps['paraPr'])
            sn = remap_attr(sn, 'charPrIDRef', maps['charPr'])
            sn = remap_attr(sn, 'nextStyleIDRef', maps['style'])
            self.appended['style'].append(re.sub(r' id="\d+"', ' id="%d"' % nid, sn, count=1))
        return maps

    # ----- 본문 -----
    def remap_section(self, xml, maps, bmap):
        xml = remap_attr(xml, 'paraPrIDRef', maps['paraPr'])
        xml = remap_attr(xml, 'charPrIDRef', maps['charPr'])
        xml = remap_attr(xml, 'styleIDRef', maps['style'])
        xml = remap_attr(xml, 'borderFillIDRef', maps['borderFill'])
        xml = remap_attr(xml, 'outlineShapeIDRef', maps['numbering'])
        if bmap:
            xml = remap_str_attr(xml, 'binaryItemIDRef', bmap)
        return xml

    def add_doc(self, doc, first=False):
        stats = {k: 0 for k in list(DEF_RE) + ['font', 'image_new', 'image_reused']}
        if first:
            for href in doc.sections:
                self.sections.append(doc.read(href))
            return stats, len(doc.sections)
        bmap = self.merge_bins(doc, stats)
        maps = self.merge_defs(doc, bmap, stats)
        for href in doc.sections:
            xml = self.remap_section(doc.text(href), maps, bmap)
            self.sections.append(xml.encode('utf-8'))
        return stats, len(doc.sections)

    # ----- 결과 만들기 -----
    def build_header(self):
        h = self.header
        # 글꼴
        def rebuild_face(mo):
            lang, cnt, body = mo.group(1), int(mo.group(2)), mo.group(3)
            add = self.font_appended.get(lang, [])
            return '<hh:fontface lang="%s" fontCnt="%d">%s%s</hh:fontface>' % (lang, cnt + len(add), body, ''.join(add))
        h = FONTFACE_RE.sub(rebuild_face, h)
        for kind, snippets in self.appended.items():
            if not snippets:
                continue
            tag = DEF_CONTAINER[kind]
            m = re.search(r'<%s itemCnt="(\d+)"' % tag, h)
            if not m:
                raise MergeError('헤더에서 <%s> 를 찾지 못했습니다' % tag)
            h = h.replace(m.group(0), '<%s itemCnt="%d"' % (tag, int(m.group(1)) + len(snippets)), 1)
            close = '</%s>' % tag
            pos = h.index(close)
            h = h[:pos] + ''.join(snippets) + h[pos:]
        total = len(self.sections)
        h = re.sub(r'(<hh:head [^>]*?)secCnt="\d+"', r'\g<1>secCnt="%d"' % total, h, count=1)
        return h

    def build_hpf(self):
        hpf = self.base.hpf
        items = list(self.manifest_items)
        spine = []
        n0 = self.base_sections
        for i in range(n0, len(self.sections)):
            items.append('<opf:item id="section%d" href="Contents/section%d.xml" media-type="application/xml"/>' % (i, i))
            spine.append('<opf:itemref idref="section%d" linear="yes"/>' % i)
        hpf = hpf.replace('</opf:manifest>', ''.join(items) + '</opf:manifest>', 1)
        hpf = hpf.replace('</opf:spine>', ''.join(spine) + '</opf:spine>', 1)
        return hpf

    def write(self, out_path):
        base = self.base
        replaced = {'Contents/header.xml': self.build_header().encode('utf-8'),
                    'Contents/content.hpf': self.build_hpf().encode('utf-8')}
        base_secs = {href: self.sections[i] for i, href in enumerate(base.sections)}
        tmp = out_path + '.tmp'
        with zipfile.ZipFile(tmp, 'w') as out:
            for info in base.zf.infolist():
                name = info.filename
                if name.endswith('/'):
                    continue
                data = replaced.get(name, base_secs.get(name, None))
                if data is None:
                    data = base.zf.read(name)
                ct = zipfile.ZIP_STORED if name == 'mimetype' else zipfile.ZIP_DEFLATED
                out.writestr(zipfile.ZipInfo(name, date_time=info.date_time), data, ct)
            for i in range(len(base.sections), len(self.sections)):
                out.writestr('Contents/section%d.xml' % i, self.sections[i], zipfile.ZIP_DEFLATED)
            for name, data in self.extra_files:
                out.writestr(name, data, zipfile.ZIP_DEFLATED)
        os.replace(tmp, out_path)


# ───────────────────────── 검사 ─────────────────────────
def verify(path):
    """합친 파일의 내부 참조가 모두 유효한지 확인. 문제 목록을 반환."""
    problems = []
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        if zf.namelist()[0] != 'mimetype':
            problems.append('mimetype 이 첫 항목이 아닙니다')
        hpf = zf.read('Contents/content.hpf').decode('utf-8')
        header = zf.read('Contents/header.xml').decode('utf-8')
        for n in names:
            if n.endswith('.xml') or n.endswith('.hpf'):
                try:
                    ET.fromstring(zf.read(n))
                except ET.ParseError as e:
                    problems.append('XML 오류 %s: %s' % (n, e))
        ids = {k: set(int(m.group(1)) for m in rx.finditer(header)) for k, rx in DEF_RE.items()}
        manifest = {}
        for mo in re.finditer(r'<opf:item ([^>]*?)/>', hpf):
            a = dict(re.findall(r'([\w:]+)="([^"]*)"', mo.group(1)))
            manifest[a.get('id')] = a.get('href')
            if a.get('href') and a['href'] not in names:
                problems.append('매니페스트 파일 없음: ' + a['href'])
        spine = re.findall(r'<opf:itemref idref="([^"]+)"', hpf)
        secs = [manifest[i] for i in spine if i in manifest and 'section' in manifest[i]]
        m = re.search(r'secCnt="(\d+)"', header)
        if m and int(m.group(1)) != len(secs):
            problems.append('secCnt(%s) 와 구역 수(%d)가 다릅니다' % (m.group(1), len(secs)))
        # 글꼴 범위
        fcnt = {mo.group(1): len(FONT_RE.findall(mo.group(3))) for mo in FONTFACE_RE.finditer(header)}
        for mo in re.finditer(r'<hh:fontRef ([^>]*)/>', header):
            for am in re.finditer(r'(\w+)="(\d+)"', mo.group(1)):
                lang = FONTREF_ATTR.get(am.group(1))
                if lang in fcnt and int(am.group(2)) >= fcnt[lang]:
                    problems.append('charPr 글꼴 번호 범위 초과 (%s=%s)' % (am.group(1), am.group(2)))
                    break
            else:
                continue
            break
        # 정의 간 참조
        for mo in DEF_RE['charPr'].finditer(header):
            for v in re.findall(r'borderFillIDRef="(\d+)"', mo.group(0)):
                if int(v) not in ids['borderFill']:
                    problems.append('charPr %s → 없는 borderFill %s' % (mo.group(1), v))
        for mo in DEF_RE['paraPr'].finditer(header):
            for v in re.findall(r'tabPrIDRef="(\d+)"', mo.group(0)):
                if int(v) not in ids['tabPr']:
                    problems.append('paraPr %s → 없는 tabPr %s' % (mo.group(1), v))
        for mo in DEF_RE['style'].finditer(header):
            for attr, kind in (('paraPrIDRef', 'paraPr'), ('charPrIDRef', 'charPr'), ('nextStyleIDRef', 'style')):
                for v in re.findall(attr + r'="(\d+)"', mo.group(0)):
                    if int(v) not in ids[kind]:
                        problems.append('style %s → 없는 %s %s' % (mo.group(1), kind, v))
        # 본문 참조
        for href in secs:
            xml = zf.read(href).decode('utf-8')
            for attr, kind in (('paraPrIDRef', 'paraPr'), ('charPrIDRef', 'charPr'),
                               ('styleIDRef', 'style'), ('borderFillIDRef', 'borderFill')):
                bad = {int(v) for v in re.findall(r'(?<![A-Za-z])' + attr + r'="(\d+)"', xml)
                       if int(v) not in ids[kind] and int(v) != NO_REF}
                if bad:
                    problems.append('%s: 없는 %s 참조 %s' % (href, attr, sorted(bad)[:5]))
            for v in set(re.findall(r'binaryItemIDRef="([^"]*)"', xml)):
                if v and (v not in manifest or manifest[v] not in names):
                    problems.append('%s: 없는 그림 참조 %s' % (href, v))
    return problems


# ───────────────────────── 실행 ─────────────────────────
def natural_key(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', s)]


def collect(inputs):
    files, skipped = [], []
    for p in inputs:
        if os.path.isdir(p):
            for n in sorted(os.listdir(p), key=natural_key):
                full = os.path.join(p, n)
                if not os.path.isfile(full) or n.startswith(('~$', '.~', '.')):
                    continue
                if n.lower().endswith('.hwpx'):
                    files.append(full)
                elif n.lower().endswith(('.hwp', '.pdf', '.xlsx', '.xls', '.docx', '.pptx', '.zip')):
                    skipped.append((full, '한글(hwpx)이 아님 — 직접 처리 필요'))
        elif os.path.isfile(p):
            files.append(p)
        else:
            raise MergeError('찾을 수 없습니다: ' + p)
    return files, skipped


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding='utf-8')
        except Exception:
            pass
    ap = argparse.ArgumentParser(description='hwpx 파일을 파일명 순서대로 하나로 합칩니다.')
    ap.add_argument('inputs', nargs='+', help='합칠 폴더 또는 hwpx 파일 (폴더는 파일명 순)')
    ap.add_argument('-o', '--output', help='저장할 파일 (기본: 합본_날짜시간.hwpx)')
    ap.add_argument('--dry-run', action='store_true', help='합치지 않고 순서만 확인')
    ap.add_argument('--strict', action='store_true', help='열 수 없는 파일이 있으면 중단 (기본은 건너뜀)')
    args = ap.parse_args(argv)

    try:
        files, skipped = collect(args.inputs)
    except MergeError as e:
        print('오류: %s' % e)
        return 1
    if not files:
        print('합칠 hwpx 파일이 없습니다.')
        return 1
    out = args.output or '합본_%s.hwpx' % datetime.now().strftime('%Y%m%d-%H%M')
    out_abs = os.path.abspath(out)
    files = [f for f in files if os.path.abspath(f) != out_abs]

    print('합칠 순서 (%d개)' % len(files))
    for i, f in enumerate(files, 1):
        print('  %2d. %s' % (i, os.path.basename(f)))
    for f, why in skipped:
        print('  ※ 제외: %s — %s' % (os.path.basename(f), why))
    if args.dry_run:
        return 0

    merged, ok, failed = None, [], []
    for f in files:
        try:
            doc = Doc(f)
        except MergeError as e:
            failed.append((f, str(e)))
            if args.strict:
                print('중단: %s — %s' % (os.path.basename(f), e))
                return 1
            continue
        try:
            if merged is None:
                merged = Merged(doc)
                stats, nsec = merged.add_doc(doc, first=True)
                note = '바탕 파일'
            else:
                stats, nsec = merged.add_doc(doc)
                parts = []
                label = {'charPr': '글자서식', 'paraPr': '문단서식', 'borderFill': '테두리/배경', 'style': '스타일',
                         'font': '글꼴', 'tabPr': '탭', 'numbering': '번호', 'bullet': '글머리',
                         'image_new': '그림 추가', 'image_reused': '그림 재사용'}
                for k, v in stats.items():
                    if v:
                        parts.append('%s %d' % (label.get(k, k), v))
                note = ', '.join(parts) if parts else '서식 동일'
            ok.append(f)
            print('  + %s  (구역 %d) — %s' % (os.path.basename(f), nsec, note))
        except MergeError as e:
            failed.append((f, str(e)))
            if args.strict:
                return 1
    if merged is None:
        print('합칠 수 있는 파일이 없습니다.')
        return 1
    merged.write(out_abs)
    problems = verify(out_abs)
    print()
    print('저장: %s  (파일 %d개 → 구역 %d개)' % (out_abs, len(ok), len(merged.sections)))
    for f, why in failed:
        print('  ※ 건너뜀: %s — %s' % (os.path.basename(f), why))
    if problems:
        print('\n[검사 실패] 내부 참조 문제 %d건:' % len(problems))
        for p in problems[:20]:
            print('  - ' + p)
        return 2
    print('내부 참조 검사: 이상 없음')
    print('※ 한글에서 열어 확인하고, 목차·쪽 번호를 갱신하세요.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
