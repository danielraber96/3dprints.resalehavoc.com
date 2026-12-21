'use strict';

class QuoteError extends Error {}

function roundTo(value, step) {
  const s = Number(step) > 0 ? Number(step) : 0.01;
  return Math.round(Math.round(value / s) * s * 100) / 100;
}

function money(v) {
  return Math.round(v * 100) / 100;
}

function pickDefault(list) {
  return list.find((x) => x.isDefault) || list[0];
}

// Does a part of this size fit the printer?
function fitsBuildVolume(sizeMm, printer) {
  const build = [printer.buildVolumeXmm, printer.buildVolumeYmm, printer.buildVolumeZmm].map(Number);
  if (printer.allowRotationToFit) {
    const a = [...sizeMm].sort((x, y) => x - y);
    const b = [...build].sort((x, y) => x - y);
    return a.every((v, i) => v <= b[i] + 1e-6);
  }
  return sizeMm.every((v, i) => v <= build[i] + 1e-6);
}

// Resolve the customer's choices against the current settings. Unknown or
// disabled choices fall back to defaults, so a stale browser can't pick
// something the shop no longer offers.
function resolveOptions(settings, opts = {}) {
  const materials = settings.materials.filter((m) => m.enabled);
  if (!materials.length) throw new QuoteError('No materials are available right now.');
  const material = materials.find((m) => m.id === opts.materialId) || materials[0];
  const colors = String(material.colors || '').split(',').map((c) => c.trim()).filter(Boolean);
  const color = colors.includes(opts.color) ? opts.color : colors[0] || '';

  const infill = settings.infillOptions.find((i) => Number(i.percent) === Number(opts.infillPercent)) || pickDefault(settings.infillOptions);
  const layer = settings.layerHeights.find((l) => Number(l.mm) === Number(opts.layerHeightMm)) || pickDefault(settings.layerHeights);
  const finishes = settings.finishes.filter((f) => f.enabled);
  const finish = finishes.find((f) => f.id === opts.finishId) || finishes[0] || { id: 'none', name: 'As printed', pricePerPart: 0, pricePerCm2: 0, extraDays: 0 };

  const maxQty = Math.max(1, Number(settings.quoting.maxQuantity) || 1);
  let quantity = Math.floor(Number(opts.quantity) || 1);
  quantity = Math.min(Math.max(quantity, 1), maxQty);

  return {
    material,
    color,
    infill,
    layer,
    finish,
    quantity,
    supports: Boolean(opts.supports) && settings.quoting.allowSupportsOption,
    rush: Boolean(opts.rush) && settings.quoting.allowRush,
  };
}

// metrics: { volumeMm3, areaMm2, sizeMm }
function quotePart(settings, metrics, opts) {
  const o = resolveOptions(settings, opts);
  const { printer, pricing } = settings;

  const fits = fitsBuildVolume(metrics.sizeMm, printer);

  const wall = Math.max(0, Number(printer.wallThicknessMm) || 0);
  const shellVol = Math.min(metrics.volumeMm3, metrics.areaMm2 * wall);
  const coreVol = Math.max(0, metrics.volumeMm3 - shellVol);
  let printedVol = shellVol + coreVol * (Number(o.infill.percent) / 100);
  printedVol *= 1 + (Number(printer.wasteFactorPercent) || 0) / 100;
  if (o.supports) printedVol *= 1 + (Number(pricing.supportSurchargePercent) || 0) / 100;

  const grams = (printedVol / 1000) * Number(o.material.densityGcm3);
  const materialCost = (grams / 1000) * Number(o.material.pricePerKg);

  const flow = Math.max(0.1, Number(printer.volumetricFlowMm3PerSec) * (Number(o.material.speedMultiplier) || 1));
  let seconds = (printedVol / flow) * (Number(o.layer.timeMultiplier) || 1);
  seconds *= 1 + (Number(printer.travelOverheadPercent) || 0) / 100;
  seconds += (Number(printer.perPartOverheadMinutes) || 0) * 60;
  const hours = seconds / 3600;
  const machineCost = hours * Number(pricing.machineHourlyRate);

  const finishCost = Number(o.finish.pricePerPart || 0) + (metrics.areaMm2 / 100) * Number(o.finish.pricePerCm2 || 0);

  let unitPrice = (materialCost + machineCost) * (1 + Number(pricing.markupPercent) / 100) + finishCost;
  unitPrice = Math.max(unitPrice, Number(pricing.minimumPricePerPart) || 0);

  const tiers = [...(pricing.quantityDiscounts || [])].sort((a, b) => b.minQuantity - a.minQuantity);
  const tier = tiers.find((t) => o.quantity >= Number(t.minQuantity));
  const discountPercent = tier ? Number(tier.discountPercent) : 0;

  let partsTotal = unitPrice * o.quantity * (1 - discountPercent / 100);
  const setupFee = Number(pricing.setupFeePerLine) || 0;
  let lineTotal = partsTotal + setupFee;
  const rushFee = o.rush ? lineTotal * ((Number(pricing.rushMultiplier) || 1) - 1) : 0;
  lineTotal += rushFee;

  const days = (o.rush ? Number(pricing.rushTurnaroundDays) : Number(pricing.standardTurnaroundDays)) + (Number(o.finish.extraDays) || 0);

  return {
    fits,
    options: {
      materialId: o.material.id,
      materialName: o.material.name,
      color: o.color,
      infillPercent: Number(o.infill.percent),
      infillLabel: o.infill.label,
      layerHeightMm: Number(o.layer.mm),
      layerLabel: o.layer.label,
      finishId: o.finish.id,
      finishName: o.finish.name,
      quantity: o.quantity,
      supports: o.supports,
      rush: o.rush,
    },
    estimate: {
      grams: Math.round(grams * 10) / 10,
      hours: Math.round(hours * 100) / 100,
      turnaroundDays: days,
    },
    breakdown: {
      material: money(materialCost),
      machine: money(machineCost),
      finish: money(finishCost),
      unitPrice: roundTo(unitPrice, pricing.roundToNearest),
      discountPercent,
      setupFee: money(setupFee),
      rushFee: money(rushFee),
    },
    lineTotal: roundTo(lineTotal, pricing.roundToNearest),
  };
}

// Totals for a whole order. lines: [{ lineTotal }]
// discount: { code, type: 'percent' | 'amount', value } or null. It comes
// off the items, before the minimum order, shipping and tax.
// extra: exempt = gift cards being bought (no discount, tax or shipping),
// physical = whether anything ships, credit = { code, balance } of a gift
// card paying for the order.
function orderTotals(settings, lineTotals, shippingId, discount = null, weightGrams = 0, extra = {}) {
  const { pricing, shipping } = settings;
  const exempt = money(Number(extra.exempt) || 0);
  const physical = extra.physical ?? true;
  const goods = money(lineTotals.reduce((a, b) => a + b, 0));
  const subtotal = money(goods + exempt);
  let discountAmount = 0;
  if (discount) {
    const v = Math.max(0, Number(discount.value) || 0);
    discountAmount = money(Math.min(goods, discount.type === 'percent' ? goods * Math.min(v, 100) / 100 : v));
  }
  const afterDiscount = money(goods - discountAmount);
  const minimum = Number(pricing.minimumOrderTotal) || 0;
  const minimumAdjustment = afterDiscount > 0 && afterDiscount < minimum ? money(minimum - afterDiscount) : 0;
  const merchandise = afterDiscount + minimumAdjustment;

  let ship;
  let shippingCost = 0;
  if (physical) {
    const options = shippingOptions(settings, weightGrams);
    ship = options.find((s) => s.id === shippingId) || options[0] || { id: 'none', name: 'No shipping', price: 0 };
    shippingCost = Number(ship.price) || 0;
    const freeOver = Number(shipping.freeShippingOver) || 0;
    if (ship.id !== 'pickup' && freeOver > 0 && merchandise >= freeOver) shippingCost = 0;
  } else {
    ship = { id: 'email', name: 'Delivered by email' };
  }

  const taxable = merchandise + (pricing.taxShipping ? shippingCost : 0);
  const tax = money(taxable * ((Number(pricing.taxRatePercent) || 0) / 100));
  const beforeCredit = money(merchandise + exempt + shippingCost + tax);
  const giftCard = extra.credit ? money(Math.min(beforeCredit, Math.max(0, Number(extra.credit.balance) || 0))) : 0;
  return {
    subtotal,
    discount: discountAmount,
    discountCode: discountAmount > 0 ? discount.code : '',
    minimumAdjustment,
    shippingId: ship.id,
    shippingName: ship.name,
    shipping: money(shippingCost),
    tax,
    giftCard,
    giftCardCode: giftCard > 0 ? extra.credit.code : '',
    total: money(beforeCredit - giftCard),
  };
}

// Parcel weight: the items plus packaging (none for an empty cart).
function parcelKg(settings, itemGrams) {
  return itemGrams > 0 ? (itemGrams + (Number(settings.shipping.packagingGrams) || 0)) / 1000 : 0;
}

// Shipping choices for a parcel of this many grams of items. Options over
// their weight limit are left out.
function shippingOptions(settings, itemGrams = 0) {
  const kg = parcelKg(settings, itemGrams);
  const list = settings.shipping.options
    .filter((s) => s.enabled && !(Number(s.maxKg) > 0 && kg > Number(s.maxKg)))
    .map((s) => {
      const extraKg = Math.max(0, Math.ceil(kg - (Number(s.includedKg) || 0) - 1e-9));
      return { id: s.id, name: s.name, price: money((Number(s.price) || 0) + extraKg * (Number(s.pricePerExtraKg) || 0)), estimatedDays: s.estimatedDays };
    });
  if (settings.shipping.localPickupEnabled) list.push({ id: 'pickup', name: settings.shipping.localPickupLabel, price: 0, estimatedDays: '' });
  return list;
}

module.exports = { quotePart, orderTotals, shippingOptions, parcelKg, fitsBuildVolume, QuoteError, money };
