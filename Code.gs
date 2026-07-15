/**
 * ระบบเยี่ยมบ้าน COC ปัว — Google Apps Script backend
 * ก่อนเผยแพร่จริง: เปลี่ยน DEFAULT_ADMIN_PASSWORD หรือกำหนด Script Property ชื่อ ADMIN_PASSWORD
 */
const SPREADSHEET_ID = '1pcF9nPNO2KbNVhIMZfA8jy14zrQTwOQGR8XZSjBGv-4';
const DEFAULT_ADMIN_USERNAME = 'admin';
const DEFAULT_ADMIN_PASSWORD = '11453';
const SESSION_SECONDS = 60 * 60;
const SHEETS = {
  USERS: ['id', 'username', 'passwordHash', 'firstName', 'lastName', 'position', 'organization', 'phone', 'role', 'status', 'createdAt'],
  PATIENTS: ['id', 'hn', 'firstName', 'lastName', 'nationalId', 'phone', 'patientType', 'subdistrict', 'diagnosis', 'status', 'nextVisitDate', 'data', 'createdAt', 'updatedAt', 'createdBy'],
  VISITS: ['id', 'patientId', 'visitDate', 'symptoms', 'pps', 'adl', 'advice', 'nextPlan', 'nextVisitDate', 'images', 'createdAt', 'createdBy']
};

function doGet() {
  setup_();
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('ระบบเยี่ยมบ้าน | COC ปัว')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function include(filename) { return HtmlService.createHtmlOutputFromFile(filename).getContent(); }

function setup_() {
  Object.keys(SHEETS).forEach(function(name) {
    var sheet = sheet_(name);
    if (sheet.getLastRow() === 0) sheet.appendRow(SHEETS[name]);
  });
  var users = records_('USERS');
  if (!users.some(function(u) { return u.username === DEFAULT_ADMIN_USERNAME; })) {
    append_('USERS', {
      id: Utilities.getUuid(), username: DEFAULT_ADMIN_USERNAME,
      passwordHash: hash_(PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD') || DEFAULT_ADMIN_PASSWORD),
      firstName: 'ผู้ดูแลระบบ', lastName: 'COC ปัว', position: 'ผู้ดูแลระบบ', organization: 'COC Center', phone: '',
      role: 'admin', status: 'approved', createdAt: new Date().toISOString()
    });
  }
}

function login(credentials) {
  setup_();
  var username = String(credentials.username || '').trim();
  var password = String(credentials.password || '');
  var user = records_('USERS').filter(function(u) { return u.username === username; })[0];
  if (!user || user.passwordHash !== hash_(password)) throw new Error('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  if (user.status !== 'approved') throw new Error('บัญชีนี้กำลังรอการอนุมัติจากผู้ดูแลระบบ');
  var token = Utilities.getUuid();
  CacheService.getScriptCache().put('session_' + token, JSON.stringify(user), SESSION_SECONDS);
  return { token: token, user: publicUser_(user) };
}

function register(payload) {
  setup_();
  var required = ['username', 'password', 'firstName', 'lastName', 'position', 'organization'];
  required.forEach(function(key) { if (!String(payload[key] || '').trim()) throw new Error('กรุณากรอกข้อมูลให้ครบถ้วน'); });
  if (!/^[a-zA-Z0-9._-]{4,30}$/.test(payload.username)) throw new Error('ชื่อผู้ใช้ต้องมี 4–30 ตัวอักษร (อังกฤษ ตัวเลข . _ หรือ -)');
  if (String(payload.password).length < 6) throw new Error('รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร');
  if (records_('USERS').some(function(u) { return u.username.toLowerCase() === String(payload.username).toLowerCase(); })) throw new Error('ชื่อผู้ใช้นี้ถูกใช้งานแล้ว');
  append_('USERS', {
    id: Utilities.getUuid(), username: String(payload.username).trim(), passwordHash: hash_(String(payload.password)),
    firstName: String(payload.firstName).trim(), lastName: String(payload.lastName).trim(), position: String(payload.position).trim(),
    organization: String(payload.organization).trim(), phone: String(payload.phone || '').trim(),
    role: 'user', status: 'pending', createdAt: new Date().toISOString()
  });
  return { message: 'ส่งคำขอสมัครเรียบร้อย โปรดรอผู้ดูแลระบบอนุมัติ' };
}

function getDashboard(token) {
  var user = requireUser_(token);
  var patients = records_('PATIENTS');
  var visits = records_('VISITS');
  var active = patients.filter(function(p) { return p.status === 'active'; });
  var types = ['Palliative care', 'LTC', 'IMC', 'หลังคลอด', 'อื่นๆ'];
  var today = new Date(); today.setHours(0,0,0,0);
  return {
    user: publicUser_(user),
    summary: { totalAll: patients.length, active: active.length, visits: visits.length, dueSoon: active.filter(function(p) { return dueDays_(p.nextVisitDate, today) >= 0 && dueDays_(p.nextVisitDate, today) <= 7; }).length, pending: user.role === 'admin' ? records_('USERS').filter(function(u) { return u.status === 'pending'; }).length : 0 },
    // total รวมผู้ป่วยทุกสถานะ (กำลังดูแล, เสียชีวิต และเยี่ยมครบแล้ว)
    byType: types.map(function(type) { return { name: type, active: active.filter(function(p) { return p.patientType === type; }).length, total: patients.filter(function(p) { return p.patientType === type; }).length }; }),
    duePatients: active.filter(function(p) { return p.nextVisitDate && dueDays_(p.nextVisitDate, today) >= 0 && dueDays_(p.nextVisitDate, today) <= 20; }).sort(function(a,b) { return a.nextVisitDate.localeCompare(b.nextVisitDate); }).slice(0, 8)
  };
}

function listPatients(token, filters) {
  requireUser_(token); filters = filters || {};
  var keyword = String(filters.keyword || '').toLowerCase();
  return records_('PATIENTS').filter(function(p) {
    var searchable = [p.hn, p.firstName, p.lastName, p.nationalId, p.diagnosis].join(' ').toLowerCase();
    return (!keyword || searchable.indexOf(keyword) > -1) && (!filters.patientType || p.patientType === filters.patientType) && (!filters.subdistrict || p.subdistrict === filters.subdistrict) && (!filters.status || p.status === filters.status);
  }).sort(function(a,b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
}

function getPatient(token, patientId) {
  requireUser_(token);
  patientId = String(patientId || '').trim();
  if (!patientId) throw new Error('ไม่ได้ระบุรหัสผู้ป่วย');
  var patient = records_('PATIENTS').filter(function(p) { return String(p.id || '') === patientId; })[0];
  if (!patient) throw new Error('ไม่พบข้อมูลผู้ป่วย');
  patient.visits = records_('VISITS').filter(function(v) { return String(v.patientId || '') === patientId; }).sort(function(a,b) { return String(b.visitDate).localeCompare(String(a.visitDate)); });
  return patient;
}

function savePatient(token, payload) {
  var user = requireUser_(token); setup_();
  ['hn', 'firstName', 'lastName', 'patientType', 'subdistrict'].forEach(function(k) { if (!String(payload[k] || '').trim()) throw new Error('กรุณากรอกข้อมูลผู้ป่วยที่จำเป็นให้ครบ'); });
  var now = new Date().toISOString();
  var record = Object.assign({}, payload, { id: payload.id || Utilities.getUuid(), status: payload.status || 'active', updatedAt: now, createdAt: payload.createdAt || now, createdBy: payload.createdBy || (user.firstName + ' ' + user.lastName) });
  record.data = JSON.stringify(payload);
  if (payload.id) update_('PATIENTS', payload.id, record); else append_('PATIENTS', record);
  return record;
}

function saveVisit(token, payload) {
  var user = requireUser_(token); setup_();
  if (!payload.patientId || !payload.visitDate) throw new Error('กรุณาระบุวันที่เยี่ยม');
  var patient = records_('PATIENTS').filter(function(p) { return String(p.id || '') === String(payload.patientId || ''); })[0];
  if (!patient) throw new Error('ไม่พบข้อมูลผู้ป่วย');
  var record = Object.assign({}, payload, { id: Utilities.getUuid(), images: JSON.stringify(payload.images || []), createdAt: new Date().toISOString(), createdBy: user.firstName + ' ' + user.lastName });
  append_('VISITS', record);
  if (payload.nextVisitDate) { patient.nextVisitDate = payload.nextVisitDate; patient.updatedAt = new Date().toISOString(); update_('PATIENTS', patient.id, patient); }
  return record;
}

/** อัปโหลดรูปที่ย่อขนาดจากหน้าเว็บไปยังโฟลเดอร์ส่วนกลางของระบบ (ไม่เปิดเป็นสาธารณะ) */
function uploadAttachments(token, files) {
  requireUser_(token);
  files = files || [];
  if (files.length > 3) throw new Error('แนบรูปได้สูงสุด 3 รูปต่อครั้ง');
  var folder = attachmentFolder_();
  return files.map(function(item) {
    if (!item || !item.base64 || !String(item.mimeType || '').match(/^image\//)) throw new Error('ไฟล์ที่แนบต้องเป็นรูปภาพ');
    var bytes = Utilities.base64Decode(item.base64);
    if (bytes.length > 5 * 1024 * 1024) throw new Error('รูปภาพแต่ละรูปต้องมีขนาดไม่เกิน 5 MB');
    var safeName = String(item.name || 'attachment.jpg').replace(/[^a-zA-Z0-9._-]/g, '_');
    var file = folder.createFile(Utilities.newBlob(bytes, item.mimeType, safeName));
    return { id: file.getId(), name: item.name || safeName, mimeType: item.mimeType, createdAt: new Date().toISOString() };
  });
}

/** ส่งข้อมูลรูปกลับเฉพาะผู้ที่มี session เพื่อใช้แสดงตัวอย่างบนหน้ารายละเอียด */
function getAttachmentData(token, fileId) {
  requireUser_(token);
  if (!fileId) throw new Error('ไม่พบไฟล์รูปภาพ');
  var blob = DriveApp.getFileById(fileId).getBlob();
  return { id: fileId, mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

function deletePatient(token, patientId) {
  var user = requireUser_(token); if (user.role !== 'admin') throw new Error('เฉพาะผู้ดูแลระบบที่ลบข้อมูลได้');
  deleteById_('PATIENTS', patientId);
  records_('VISITS').filter(function(v) { return v.patientId === patientId; }).forEach(function(v) { deleteById_('VISITS', v.id); });
  return true;
}

function listUsers(token) { var user = requireUser_(token); if (user.role !== 'admin') throw new Error('ไม่มีสิทธิ์เข้าถึง'); return records_('USERS').map(publicUser_); }
function updateUserStatus(token, userId, status) { var user = requireUser_(token); if (user.role !== 'admin') throw new Error('ไม่มีสิทธิ์เข้าถึง'); if (!['approved','rejected'].includes(status)) throw new Error('สถานะไม่ถูกต้อง'); var found = records_('USERS').filter(function(u){ return u.id === userId; })[0]; if (!found) throw new Error('ไม่พบผู้ใช้'); found.status = status; update_('USERS', userId, found); return true; }
function updateUserRole(token, userId, role) {
  var user = requireUser_(token);
  if (user.role !== 'admin') throw new Error('ไม่มีสิทธิ์เข้าถึง');
  if (!['admin', 'user'].includes(role)) throw new Error('บทบาทไม่ถูกต้อง');
  if (String(user.id) === String(userId)) throw new Error('ไม่สามารถเปลี่ยนสิทธิ์ของบัญชีที่กำลังใช้งานอยู่');
  var found = records_('USERS').filter(function(u){ return String(u.id) === String(userId); })[0];
  if (!found) throw new Error('ไม่พบผู้ใช้');
  found.role = role;
  if (role === 'admin') found.status = 'approved';
  update_('USERS', userId, found);
  return true;
}
function changePassword(token, oldPassword, newPassword) { var user = requireUser_(token); if (user.passwordHash !== hash_(oldPassword)) throw new Error('รหัสผ่านเดิมไม่ถูกต้อง'); if (String(newPassword).length < 6) throw new Error('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร'); user.passwordHash = hash_(newPassword); update_('USERS', user.id, user); return true; }

function requireUser_(token) {
  if (!token) throw new Error('กรุณาเข้าสู่ระบบ');
  var raw = CacheService.getScriptCache().get('session_' + token);
  if (!raw) throw new Error('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
  CacheService.getScriptCache().put('session_' + token, raw, SESSION_SECONDS);
  return JSON.parse(raw);
}
function publicUser_(u) { return { id:u.id, username:u.username, firstName:u.firstName, lastName:u.lastName, position:u.position, organization:u.organization, phone:u.phone, role:u.role, status:u.status, createdAt:u.createdAt }; }
function sheet_(name) { return SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(name) || SpreadsheetApp.openById(SPREADSHEET_ID).insertSheet(name); }
function records_(name) {
  var sh = sheet_(name), values = sh.getDataRange().getValues(); if (values.length < 2) return [];
  var headers = values.shift(); return values.filter(function(row) { return row[0]; }).map(function(row) { var obj={}; headers.forEach(function(h,i){ var value=row[i]; obj[h] = value instanceof Date ? Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ssXXX") : value; }); if (obj.data) { try { obj = Object.assign(obj, JSON.parse(obj.data)); } catch(e) {} } if (obj.images) { try { obj.images = JSON.parse(obj.images); } catch(e) {} } return obj; });
}
function append_(name, object) { var headers=SHEETS[name]; sheet_(name).appendRow(headers.map(function(h){ var v=object[h]; return typeof v === 'object' ? JSON.stringify(v) : (v === undefined ? '' : v); })); }
function update_(name, id, object) { var sh=sheet_(name), values=sh.getDataRange().getValues(), headers=values[0], index=headers.indexOf('id'); for(var r=1;r<values.length;r++) if(String(values[r][index])===String(id)) { sh.getRange(r+1,1,1,headers.length).setValues([headers.map(function(h){ var v=object[h]; return typeof v === 'object' ? JSON.stringify(v) : (v === undefined ? '' : v); })]); return; } throw new Error('ไม่พบข้อมูลสำหรับแก้ไข'); }
function deleteById_(name,id) { var sh=sheet_(name), values=sh.getDataRange().getValues(), index=values[0].indexOf('id'); for(var r=1;r<values.length;r++) if(String(values[r][index])===String(id)) { sh.deleteRow(r+1); return; } }
function hash_(value) { var bytes=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value)); return bytes.map(function(b){ var x=(b+256)%256; return ('0'+x.toString(16)).slice(-2); }).join(''); }
function dueDays_(dateString,today) { if(!dateString)return -9999; var d=new Date(dateString); d.setHours(0,0,0,0); return Math.ceil((d-today)/86400000); }
function attachmentFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('ATTACHMENT_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { props.deleteProperty('ATTACHMENT_FOLDER_ID'); } }
  var folder = DriveApp.createFolder('COC Home Visit Attachments');
  props.setProperty('ATTACHMENT_FOLDER_ID', folder.getId());
  return folder;
}
