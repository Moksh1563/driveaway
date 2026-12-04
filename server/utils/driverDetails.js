/**
 * Driver details a booking must carry, checked on the server so a request that skips the website's
 * form is refused too. The website (src/hooks/useFieldErrors.js) uses the same rules.
 * Required: name, mobile, licence, date of birth (18+), ID proof type and number, address and an
 * emergency contact with a different mobile. Optional: contact email and requests.
 */
const { todayStart } = require('./dates');

const ID_PROOFS = {
  'Aadhaar Card': { re: /^[2-9]\d{11}$/, example: '12 digits, like 2345 6789 0123' },
  'PAN Card': { re: /^[A-Z]{5}\d{4}[A-Z]$/, example: 'like ABCDE1234F' },
  Passport: { re: /^[A-Z]\d{7}$/, example: 'a letter and 7 digits, like K1234567' },
  'Voter ID': { re: /^[A-Z]{3}\d{7}$/, example: '3 letters and 7 digits, like ABC1234567' },
};
const MIN_AGE = 18;

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const compact = (v) => text(v).replace(/[\s\-().]/g, '');
const isIndianMobile = (v) => /^(\+?91)?[6-9]\d{9}$/.test(compact(v));
const lastTen = (v) => compact(v).slice(-10);
const isLicence = (v) => /^[A-Z]{2}\d[0-9A-Z]{7,15}$/i.test(text(v).replace(/[\s\-/.]/g, ''));
const idNumber = (v) => text(v).replace(/[\s-]/g, '').toUpperCase();

/** "YYYY-MM-DD" as a UTC date, or null when it is not a real calendar day */
const parseBirthDay = (v) => {
  const s = text(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : d;
};

/** The date someone born on `day` turns `years`, as a UTC date */
const birthdayAt = (day, years) => new Date(Date.UTC(day.getUTCFullYear() + years, day.getUTCMonth(), day.getUTCDate()));

/**
 * Returns { message } for the first problem, or { values } with the cleaned details to store.
 */
function checkDriverDetails(body) {
  const name = text(body.customerName);
  if (name.length < 2 || name.length > 80) return { message: "Enter the driver's full name" };
  if (!isIndianMobile(body.customerPhone)) return { message: 'Enter a 10-digit Indian mobile number for the driver' };
  if (!isLicence(body.licenseNumber) || text(body.licenseNumber).length > 40) {
    return { message: 'Enter the driving licence number as printed, like GJ01 2020 0001234' };
  }

  const dob = parseBirthDay(body.dateOfBirth);
  if (!dob || dob < new Date('1900-01-01T00:00:00.000Z') || dob > todayStart()) return { message: "Enter the driver's date of birth" };
  if (birthdayAt(dob, MIN_AGE) > todayStart()) return { message: `The driver must be at least ${MIN_AGE}` };

  const proof = ID_PROOFS[text(body.idProofType)];
  if (!proof) return { message: 'Choose an ID proof: Aadhaar Card, PAN Card, Passport or Voter ID' };
  const idNo = idNumber(body.idProofNumber);
  if (!proof.re.test(idNo)) return { message: `Enter the ${text(body.idProofType)} number, ${proof.example}` };

  const address = text(body.address);
  if (address.length < 10 || address.length > 300) return { message: 'Enter the full address (at least 10 characters)' };

  const contact = text(body.emergencyContact);
  if (contact.length < 2 || contact.length > 80) return { message: 'Enter the name of an emergency contact' };
  if (!isIndianMobile(body.emergencyPhone)) return { message: 'Enter a 10-digit Indian mobile number for the emergency contact' };
  if (lastTen(body.emergencyPhone) === lastTen(body.customerPhone)) {
    return { message: "The emergency contact needs a different number from the driver's" };
  }

  return {
    values: {
      customerName: name,
      customerPhone: text(body.customerPhone).slice(0, 20),
      licenseNumber: text(body.licenseNumber).slice(0, 40),
      dateOfBirth: dob,
      idProofType: text(body.idProofType),
      idProofNumber: idNo,
      address,
      emergencyContact: contact,
      emergencyPhone: text(body.emergencyPhone).slice(0, 20),
    },
  };
}

module.exports = { checkDriverDetails, isIndianMobile, parseBirthDay, birthdayAt, ID_PROOFS, MIN_AGE };
