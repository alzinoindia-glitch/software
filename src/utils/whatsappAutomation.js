import { isImeiTrackedCategory } from './customTaxonomy.js';

// ALZINO Automated WhatsApp Customer Hub
// Automatically generates and opens official branded WhatsApp receipts, repair updates, and Khata payment links

/**
 * Format clean, professional WhatsApp text receipt
 */
export function generateWhatsAppInvoiceText(invoice, shopConfig = {}) {
  const shopName = shopConfig.name || 'ALZINO';
  const shopPhone = shopConfig.phone || '98490 82741';
  const shopAddress = shopConfig.address || 'Old Bus Stand, Bodhan, Nizamabad, Telangana – 503185';
  const gstin = shopConfig.gstin || '';

  const isNonGst = Boolean(invoice.isNonGst);
  const title = isNonGst ? 'ESTIMATE / CASH MEMO' : 'GST TAX INVOICE';

  const itemsList = (invoice.items || []).map((item, idx) => {
    // `imeis` is also the legacy storage field for appliance serial numbers.
    // Only cellular devices should be labelled IMEI on customer receipts.
    const identifiers = [item.imeis, item.serialNumbers, item.serialNumber]
      .flatMap(value => Array.isArray(value) ? value : [value])
      .map(value => String(value || '').trim())
      .filter(Boolean);
    const uniqueIdentifiers = [...new Set(identifiers)];
    const identifierLabel = isImeiTrackedCategory(item.category) ? 'IMEI' : 'Serial No.';
    const identifiersStr = uniqueIdentifiers.length
      ? `\n   ${identifierLabel}: ${uniqueIdentifiers.join(', ')}`
      : '';
    const warrantyStr = item.warranty ? `\n   Warranty: ${item.warranty}` : '';
    const policies = Array.isArray(item.termsAndConditions)
      ? item.termsAndConditions.map(term => typeof term === 'string' ? term.trim() : term?.text || '').filter(Boolean)
      : typeof item.termsAndConditions === 'string' ? item.termsAndConditions.split(/\r?\n|•/).map(term => term.trim()).filter(Boolean) : [];
    const policiesStr = policies.length ? `\n   Policies: ${policies.join('; ')}` : '';
    return `${idx + 1}. *${item.name}*\n   Qty: ${item.qty} × ₹${Number(item.rate).toLocaleString('en-IN')}${identifiersStr}${warrantyStr}${policiesStr}`;
  }).join('\n\n');

  const paymentMode = invoice.paymentMode || 'Cash';
  const paymentStatus = invoice.paymentStatus === 'KHATA_DUE'
    ? 'Khata Credit (Payment Due)'
    : 'PAID';

  let text = `*${shopName.toUpperCase()} • ${title}*\n`;
  text += `${shopAddress}\n`;
  text += `Helpline: ${shopPhone}\n`;
  if (!isNonGst && gstin) {
    text += `GSTIN: ${gstin}\n`;
  }
  text += `--------------------------------\n`;
  text += `*Bill No:* ${invoice.invoiceNo}\n`;
  text += `*Date:* ${invoice.date}\n`;
  text += `*Customer:* ${invoice.customerName || 'Walk-in'}\n`;
  if (invoice.customerPhone) {
    text += `*Phone:* ${invoice.customerPhone}\n`;
  }
  text += `--------------------------------\n`;
  text += `*ITEMS PURCHASED:*\n\n${itemsList}\n`;
  text += `--------------------------------\n`;
  if (invoice.discount > 0) {
    text += `*Discount Applied:* ₹${Number(invoice.discount).toLocaleString('en-IN')}\n`;
  }
  text += `*Total Bill Amount:* ₹${Number(invoice.grandTotal).toLocaleString('en-IN')}\n`;
  if (invoice.advancePaid > 0) {
    text += `*Advance Paid Earlier (Intake):* -₹${Number(invoice.advancePaid).toLocaleString('en-IN')}\n`;
    if (invoice.khataDue === 0) {
      text += `*Amount Collected Today:* ₹${Number(invoice.balanceCollectedNow ?? (invoice.grandTotal - invoice.advancePaid)).toLocaleString('en-IN')} (${paymentMode})\n`;
      text += `*Total Paid (Advance + Today):* ₹${Number(invoice.grandTotal).toLocaleString('en-IN')}\n`;
      text += `*Balance Remaining Due:* ₹0 (Paid in Full)\n`;
    }
  } else {
    text += `*Paid via:* ${paymentMode} (${paymentStatus})\n`;
  }
  
  if (invoice.khataDue > 0) {
    text += `*Balance Remaining (Khata):* ₹${Number(invoice.khataDue).toLocaleString('en-IN')}\n`;
  }
  text += `--------------------------------\n`;
  text += `*Thank you for choosing ${shopName}!* Official box with warranty registered.\n`;
  text += `Need assistance or accessories? Reply to this message anytime.`;

  return text;
}

/**
 * Open WhatsApp directly with invoice text prefilled for customer
 */
export function openWhatsAppInvoice(invoice, shopConfig = {}) {
  if (!invoice) return false;
  const rawPhone = String(invoice.customerPhone || '').replace(/\D/g, '');
  const cleanPhone = rawPhone.length === 10 ? `91${rawPhone}` : (rawPhone.startsWith('91') && rawPhone.length === 12 ? rawPhone : null);

  const text = generateWhatsAppInvoiceText(invoice, shopConfig);
  const encodedText = encodeURIComponent(text);

  if (cleanPhone) {
    const url = `https://wa.me/${cleanPhone}?text=${encodedText}`;
    window.open(url, '_blank');
    return true;
  } else {
    // If no valid phone, open WhatsApp Web with message ready to pick contact
    const url = `https://wa.me/?text=${encodedText}`;
    window.open(url, '_blank');
    return true;
  }
}

/**
 * Repair Lab Service Status WhatsApp Message
 */
export function generateWhatsAppRepairText(job, shopConfig = {}, statusType = 'received') {
  const shopName = shopConfig.name || 'ALZINO';
  const shopPhone = shopConfig.phone || '+91 91212 12292';

  if (statusType === 'payment-pending') {
    const amountDue = Math.max(0, Number(job.balanceDue ?? job.khataDue) || 0);
    const total = Number(job.billedAt || job.finalPrice || job.estimatedCost) || 0;
    const paid = Number(job.paidAmount ?? job.advancePaid) || 0;
    return `⏳ *REPAIR PAYMENT PENDING • ${shopName.toUpperCase()}*\n\n` +
      `Dear ${job.customerName || 'Customer'},\n` +
      `Your ${job.deviceModel || 'device'} has been successfully delivered.\n\n` +
      `*Repair Bill:* ${job.invoiceNo || job.jobId}\n` +
      `*Final Bill Amount:* ₹${total.toLocaleString('en-IN')}\n` +
      `*Paid:* ₹${paid.toLocaleString('en-IN')}\n` +
      `*Outstanding Balance:* ₹${amountDue.toLocaleString('en-IN')}\n\n` +
      `Please clear the outstanding repair balance at your convenience. Contact us if you have already paid.\n\n` +
      `Thank you for your support!\n\n` +
      `*${shopName}*\n${shopConfig.address || 'Bodhan, Telangana'}\n${shopConfig.website || 'www.alzino.shop'}\nSupport: ${shopPhone}`;
  }

  if (statusType === 'delivered') {
    const amountDue = Math.max(0, Number(job.balanceDue ?? job.khataDue) || 0);
    return `✅ *DEVICE DELIVERED • ${shopName.toUpperCase()}*\n\n` +
      `Dear ${job.customerName || 'Customer'},\n` +
      `Your ${job.deviceModel || 'device'} has been successfully delivered.\n` +
      `*Repair Bill:* ${job.invoiceNo || job.jobId}\n` +
      `*Payment Status:* ${amountDue > 0 ? `Pending ₹${amountDue.toLocaleString('en-IN')}` : 'Paid in full'}\n\n` +
      `Thank you for your support!\n\n` +
      `*${shopName}*\n${shopConfig.address || 'Bodhan, Telangana'}\n${shopConfig.website || 'www.alzino.shop'}\nSupport: ${shopPhone}`;
  }

  if (statusType === 'completed') {
    const totalText = job.billedAt ? `₹${Number(job.billedAt).toLocaleString('en-IN')}` : (job.costInformedAfterChecking ? 'Informed after checking' : `₹${Number(job.estimatedCost || 0).toLocaleString('en-IN')}`);
    const balanceText = job.balanceDue !== undefined ? `₹${Number(job.balanceDue || 0).toLocaleString('en-IN')}` : (job.costInformedAfterChecking ? 'Informed after checking' : `₹${Number((job.estimatedCost || 0) - (job.advancePaid || 0)).toLocaleString('en-IN')}`);

    return `*${shopName.toUpperCase()} | REPAIR COMPLETION NOTICE*\n` +
      `Repair Service Receipt\n` +
      `${shopConfig.address || 'Old Bus Stand, Bodhan, Nizamabad, Telangana – 503185'}\n` +
      `Phone: ${shopPhone}\n` +
      `--------------------------------\n` +
      `*Job Token:* ${job.jobId}\n` +
      `*Customer:* ${job.customerName || 'Customer'}\n` +
      `*Device:* ${job.deviceModel || 'Device'}\n` +
      `*Status:* Ready for collection\n` +
      `*Total Amount:* ${totalText}\n` +
      `*Advance Paid:* ₹${Number(job.advancePaid || 0).toLocaleString('en-IN')}\n` +
      `*Balance Due:* ${balanceText}\n` +
      `--------------------------------\n` +
      `Please collect your device from our service counter. Contact us if you have any questions.`;
  }

  const estCostText = job.costInformedAfterChecking 
    ? 'Informed after checking' 
    : `₹${Number(job.estimatedCost || 0).toLocaleString('en-IN')}`;

  return `*${shopName.toUpperCase()} | REPAIR SERVICE RECEIPT*\n` +
    `Device Intake / Job Token\n` +
    `${shopConfig.address || 'Old Bus Stand, Bodhan, Nizamabad, Telangana – 503185'}\n` +
    `Phone: ${shopPhone}\n` +
    `--------------------------------\n` +
    `*Job Token:* ${job.jobId}\n` +
    `*Date Received:* ${job.date || '—'}\n` +
    `*Customer:* ${job.customerName || 'Customer'}\n` +
    `*Device:* ${job.deviceModel || 'Device'}\n` +
    `*Reported Issue:* ${(job.issues || []).join(', ') || 'To be inspected'}\n` +
    `*Estimated Cost:* ${estCostText}\n` +
    `*Advance Received:* ₹${Number(job.advancePaid || 0).toLocaleString('en-IN')}\n` +
    `--------------------------------\n` +
    `Keep this job token for service updates and device collection. We will contact you when the device is ready.`;
}

export function openWhatsAppRepairUpdate(job, shopConfig = {}, statusType = 'received') {
  if (!job) return false;
  const rawPhone = String(job.customerMobile || '').replace(/\D/g, '');
  const cleanPhone = rawPhone.length === 10 ? `91${rawPhone}` : (rawPhone.startsWith('91') && rawPhone.length === 12 ? rawPhone : null);
  const text = generateWhatsAppRepairText(job, shopConfig, statusType);
  const encoded = encodeURIComponent(text);

  const url = cleanPhone ? `https://wa.me/${cleanPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  window.open(url, '_blank');
  return true;
}

/**
 * Customer Khata Pending Balance WhatsApp Reminder
 */
export function generateWhatsAppKhataReminderText(customer, shopConfig = {}) {
  const shopName = shopConfig.name || 'ALZINO';
  const upiId = shopConfig.upiId || 'alzino.bodhan@okhdfcbank';
  const balance = Number(customer.balanceDue || 0).toLocaleString('en-IN');

  return `🔔 *PAYMENT REMINDER • ${shopName.toUpperCase()}*\n\n` +
    `Dear ${customer.name},\n` +
    `This is a gentle balance reminder regarding your store Khata account at ${shopName}, Bodhan.\n\n` +
    `💰 *Outstanding Balance:* ₹${balance}\n\n` +
    `You can clear your balance via UPI directly using the ID below:\n` +
    `📱 *UPI ID:* ${upiId}\n\n` +
    `Or visit our showroom at ${shopConfig.address || 'Old Bus Stand, Bodhan, Nizamabad, Telangana – 503185'}.\n` +
    `Thank you for your business! 🙏`;
}

export function openWhatsAppKhataReminder(customer, shopConfig = {}) {
  if (!customer) return false;
  const rawPhone = String(customer.phone || '').replace(/\D/g, '');
  const cleanPhone = rawPhone.length === 10 ? `91${rawPhone}` : (rawPhone.startsWith('91') && rawPhone.length === 12 ? rawPhone : null);
  const text = generateWhatsAppKhataReminderText(customer, shopConfig);
  const encoded = encodeURIComponent(text);

  const url = cleanPhone ? `https://wa.me/${cleanPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  window.open(url, '_blank');
  return true;
}
