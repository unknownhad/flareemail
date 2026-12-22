import { strToU8, unzipSync, zipSync } from "fflate";
import { desktopTypes, fileGroups } from "../../shared/drive";

export const webTypes = ["docx", "xlsx", "pptx"];
export function outputType(ext: string) {
  if (fileGroups.documents.includes(ext)) return "docx";
  if (fileGroups.spreadsheets.includes(ext)) return "xlsx";
  if (fileGroups.presentations.includes(ext)) return "pptx";
  return ext;
}

// Inspect the central directory only. Leave decompression and document parsing
// to the editor worker; a small upload can contain hundreds of MB of XML.
export function checkPackage(bytes: ArrayBuffer, ext: string) {
  if (!desktopTypes.includes(ext)) return;
  const input = new Uint8Array(bytes);
  if (input[0] === 0xd0 && input[1] === 0xcf) {
    throw new Error("This file may be password protected or in an older format. Open an unlocked copy with the correct extension.");
  }
  const main = ext === "docx" ? "word/document.xml" : ext === "xlsx" ? "xl/workbook.xml" :
    ext === "pptx" ? "ppt/presentation.xml" : "content.xml";
  let count = 0, total = 0, found = false;
  const large = new Error("This file expands beyond the web editor’s limit. Download it to open locally.");
  try {
    unzipSync(input, { filter({ name, originalSize }) {
      total += originalSize;
      if (++count > 4096 || total > 96 * 1024 * 1024 || originalSize > 32 * 1024 * 1024) throw large;
      if (name === main && originalSize > 0) found = true;
      return false;
    } });
  } catch (error) {
    if (error === large) throw error;
    found = false;
  }
  if (!found) throw new Error(`This isn’t a readable .${ext} file. Check its format or upload a complete copy.`);
}

// Small, local Open XML templates. The editor receives an ordinary file,
// so new and uploaded documents use the same open, save and recovery paths.
const schema = "http://schemas.openxmlformats.org";
const rel = `${schema}/officeDocument/2006/relationships`;
const packageRel = `${schema}/package/2006/relationships`;
function relationships(...pairs: [string, string][]) {
  return `<Relationships xmlns="${packageRel}">${pairs.map(([type, target], i) =>
    `<Relationship Id="rId${i + 1}" Type="${type === "metadata/core-properties" ? packageRel : rel}/${type}" Target="${target}"/>`).join("")}</Relationships>`;
}
const pns = `xmlns:p="${schema}/presentationml/2006/main" xmlns:a="${schema}/drawingml/2006/main" xmlns:r="${rel}"`;
const group = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`;
function placeholder(id: number, type: string, y: number, size: number) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${type}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}" idx="${id - 2}"/></p:nvPr></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="914400" y="${y}"/><a:ext cx="10363200" cy="1250000"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
    <p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"><a:defRPr sz="${size}"/></a:pPr><a:endParaRPr sz="${size}"/></a:p></p:txBody></p:sp>`;
}

// A slide master needs its own DrawingML theme, including three entries in
// each style matrix. This also supplies colors for shapes inserted later.
function slideTheme() {
  const colors = {
    dk1: "17223B", lt1: "FFFFFF", dk2: "354565", lt2: "EFF3FA",
    accent1: "2854CE", accent2: "6642C5", accent3: "087350", accent4: "B6410A",
    accent5: "AB2463", accent6: "006C83", hlink: "2854CE", folHlink: "6642C5",
  };
  const font = `<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>`;
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`;
  return `<a:theme xmlns:a="${schema}/drawingml/2006/main" name="Flare"><a:themeElements>
    <a:clrScheme name="Flare">${Object.entries(colors).map(([key, value]) =>
      `<a:${key}><a:srgbClr val="${value}"/></a:${key}>`).join("")}</a:clrScheme>
    <a:fontScheme name="Flare"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>
    <a:fmtScheme name="Flare"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>
    <a:lnStyleLst>${[9525, 19050, 28575].map((width) => `<a:ln w="${width}">${fill}</a:ln>`).join("")}</a:lnStyleLst>
    <a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst>
    <a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

export function blankFile(ext: string) {
  const parts: Record<string, string> = {};
  const types: Record<string, string> = {};
  function part(path: string, type: string, xml: string) {
    types[path] = type;
    parts[path] = xml;
  }
  if (ext === "docx") {
    part("word/document.xml", "wordprocessingml.document.main",
      `<w:document xmlns:w="${schema}/wordprocessingml/2006/main" xmlns:r="${rel}"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr></w:p>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1260" w:right="1440" w:bottom="1260" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>
      </w:body></w:document>`);
    parts["word/_rels/document.xml.rels"] = relationships(["styles", "styles.xml"]);
    part("word/styles.xml", "wordprocessingml.styles",
      `<w:styles xmlns:w="${schema}/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>
        <w:pPr><w:spacing w:after="120" w:line="288" w:lineRule="auto"/></w:pPr>
        <w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:style>
      </w:styles>`);
  } else if (ext === "xlsx") {
    const ns = `${schema}/spreadsheetml/2006/main`;
    part("xl/workbook.xml", "spreadsheetml.sheet.main",
      `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    parts["xl/_rels/workbook.xml.rels"] = relationships(["worksheet", "worksheets/sheet1.xml"], ["styles", "styles.xml"]);
    part("xl/worksheets/sheet1.xml", "spreadsheetml.worksheet", `<worksheet xmlns="${ns}"><sheetData/></worksheet>`);
    // Formatting commands reference style 0. Supply the named Normal style
    // so independent readers don't have to substitute their own default.
    const xf = `numFmtId="0" fontId="0" fillId="0" borderId="0"`;
    part("xl/styles.xml", "spreadsheetml.styles", `<styleSheet xmlns="${ns}">
      <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
      <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
      <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
      <cellStyleXfs count="1"><xf ${xf}/></cellStyleXfs><cellXfs count="1"><xf ${xf} xfId="0"/></cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>`);
  } else if (ext === "pptx") {
    part("ppt/presentation.xml", "presentationml.presentation.main",
      `<p:presentation ${pns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
      <p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/>
      <p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
    parts["ppt/_rels/presentation.xml.rels"] = relationships(["slideMaster", "slideMasters/slideMaster1.xml"], ["slide", "slides/slide1.xml"]);
    const title = placeholder(2, "ctrTitle", 1940000, 4200) + placeholder(3, "subTitle", 3320000, 2400);
    const scene = (shapes = "") => `<p:cSld><p:spTree>${group}${shapes}</p:spTree></p:cSld>`;
    part("ppt/slides/slide1.xml", "presentationml.slide", `<p:sld ${pns}>${scene(title)}</p:sld>`);
    part("ppt/slideLayouts/slideLayout1.xml", "presentationml.slideLayout", `<p:sldLayout ${pns} type="title">${scene(title)}</p:sldLayout>`);
    part("ppt/slideMasters/slideMaster1.xml", "presentationml.slideMaster",
      `<p:sldMaster ${pns}>${scene()}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
      <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`);
    const layout: [string, string] = ["slideLayout", "../slideLayouts/slideLayout1.xml"];
    parts["ppt/slides/_rels/slide1.xml.rels"] = relationships(layout);
    part("ppt/theme/theme1.xml", "theme", slideTheme());
    parts["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = relationships(layout, ["theme", "../theme/theme1.xml"]);
    parts["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = relationships(["slideMaster", "../slideMasters/slideMaster1.xml"]);
  } else throw new Error("Choose a supported document format.");
  // File → Document details reads this part even for a brand-new file.
  // Keep it empty so templates contain no identifying author metadata.
  parts["docProps/core.xml"] = `<cp:coreProperties xmlns:cp="${schema}/package/2006/metadata/core-properties"/>`;
  parts["_rels/.rels"] = relationships(["officeDocument", Object.keys(types)[0]], ["metadata/core-properties", "docProps/core.xml"]);
  parts["[Content_Types].xml"] = `<Types xmlns="${schema}/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>${Object.entries(types).map(([name, type]) =>
      `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join("")}</Types>`;
  return new Uint8Array(zipSync(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)]))));
}
