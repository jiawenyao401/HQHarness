// E10 ordinary supporting attachments. Invoice admission keeps its PDF/OFD contract.
export const supportMediaTypes = {
  ofd: 'application/ofd', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  docm: 'application/vnd.ms-word.document.macroenabled.12', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroenabled.12', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', zip: 'application/zip', rar: 'application/vnd.rar', log: 'text/plain', csv: 'text/csv',
  ttf: 'font/ttf', license: 'application/octet-stream', wewf: 'application/octet-stream',
  mp3: 'audio/mpeg', mp4: 'video/mp4', wmv: 'video/x-ms-wmv', ico: 'image/x-icon', bmp: 'image/bmp',
  tif: 'image/tiff', eml: 'message/rfc822', avi: 'video/x-msvideo', wav: 'audio/wav', mid: 'audio/midi',
  xml: 'application/xml', wps: 'application/vnd.ms-works', sql: 'application/sql', tsf: 'application/octet-stream',
  dwg: 'image/vnd.dwg', wef: 'application/octet-stream', pfx: 'application/x-pkcs12', jks: 'application/octet-stream',
  ief: 'image/ief', '7z': 'application/x-7z-compressed', gz: 'application/gzip', arj: 'application/x-arj',
  z: 'application/x-compress', flac: 'audio/flac', ape: 'audio/ape', wma: 'audio/x-ms-wma', aac: 'audio/aac',
  m4a: 'audio/mp4', au: 'audio/basic', ram: 'audio/x-pn-realaudio', mmf: 'application/vnd.smaf', aif: 'audio/aiff',
  mkv: 'video/x-matroska', swf: 'application/x-shockwave-flash', rmvb: 'application/vnd.rn-realmedia-vbr',
  mov: 'video/quicktime', mpg: 'video/mpeg', psd: 'image/vnd.adobe.photoshop', rtf: 'application/rtf',
  hlp: 'application/winhlp', jar: 'application/java-archive'
}

export function supportsSignature(bytes, extension, hasZipParts) {
  const text = (s, offset = 0) => bytes.subarray(offset, offset + s.length).toString('latin1') === s
  const hex = s => bytes.subarray(0, s.length / 2).toString('hex') === s
  switch (extension) {
    case 'docm': return hasZipParts(bytes, ['[Content_Types].xml', 'word/document.xml'])
    case 'xlsx': case 'xlsm': return hasZipParts(bytes, ['[Content_Types].xml', 'xl/workbook.xml'])
    case 'pptx': return hasZipParts(bytes, ['[Content_Types].xml', 'ppt/presentation.xml'])
    case 'xls': case 'ppt': return hex('d0cf11e0a1b11ae1')
    case 'txt': case 'log': case 'csv': case 'sql': case 'eml':
      return hex('fffe') || hex('feff') || !bytes.includes(0)
    case 'xml': return hex('fffe') || hex('feff') || /^\s*</u.test(bytes.subarray(0, 4096).toString('utf8'))
    case 'zip': case 'jar': return hex('504b0304') || hex('504b0506')
    case 'rar': return hex('526172211a07')
    case '7z': return hex('377abcaf271c')
    case 'gz': return hex('1f8b')
    case 'z': return hex('1f9d')
    case 'gif': return text('GIF87a') || text('GIF89a')
    case 'bmp': return text('BM')
    case 'tif': return hex('49492a00') || hex('4d4d002a') || hex('49492b00') || hex('4d4d002b')
    case 'ico': return hex('00000100')
    case 'flac': return text('fLaC')
    case 'ape': return text('MAC ')
    case 'mid': return text('MThd')
    case 'wav': return (text('RIFF') || text('RF64')) && text('WAVE', 8)
    case 'avi': return text('RIFF') && text('AVI ', 8)
    case 'aif': return text('FORM') && (text('AIFF', 8) || text('AIFC', 8))
    case 'wmv': case 'wma': return hex('3026b2758e66cf11a6d900aa0062ce6c')
    case 'mkv': return hex('1a45dfa3')
    case 'psd': return text('8BPS')
    case 'rtf': return text('{\\rtf')
    // Opaque support files travel as attachments. Only the invoice path asks OA to recognise a bill.
    default: return Object.hasOwn(supportMediaTypes, extension)
  }
}
