/**
 * Harvest Day figuring shared by the screen and the Electron tests.
 * Packing, cover, inoculant, and labour follow the HMC PGCIL formulas.
 * Silage does not use the electricity line, the loader, or the mill operator.
 * Chopping and trucking stay on the silage breakouts. Plastics, oxygen
 * barrier, and inoculant models are a shared saved list.
 * Moisture over the contract cap does not change these tons.
 */
const HmcFiguring = (function () {
  'use strict'

  const GRIND_TONS_PER_MINUTE = 1.12
  const SINGLE_DOSE_GALLONS_PER_MINUTE = 0.25

  // Growers of haylage and small grains are paid at 12% moisture (88% DM). Their
  // truckers and choppers are paid at 30% moisture (70% DM).
  const CONTRACTS = {
    corn_silage: { pricing: 'standing_dm', payTargetDmPct: 30, maxMoisturePct: 68 },
    sorghum_silage: { pricing: 'standing_dm', payTargetDmPct: 30, maxMoisturePct: 68 },
    alfalfa_silage: { pricing: 'dry_hay', payTargetDmPct: 88, haulTargetDmPct: 70, maxMoisturePct: 66.9 },
    small_grains_silage: { pricing: 'dry_hay', payTargetDmPct: 88, haulTargetDmPct: 70, maxMoisturePct: 66.9 },
  }

  function num(value) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }

  function money(value) {
    return Math.round(num(value) * 100) / 100
  }

  /**
   * The day of a saved time, or of now, on this computer's clock. Times are saved
   * in UTC, where an evening is already the next day. A date with no time is
   * returned as it is.
   */
  function localDay(value = new Date()) {
    const text = value instanceof Date ? '' : String(value ?? '').trim()
    if (!(value instanceof Date) && !/^\d{4}-\d{2}-\d{2}/.test(text)) return ''
    if (text.length === 10) return text
    const at = value instanceof Date ? value : new Date(text)
    if (Number.isNaN(at.getTime())) return text.slice(0, 10)
    const two = (n) => String(n).padStart(2, '0')
    return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  }

  /** A saved time to read, on this computer's clock: "Oct 5, 2026, 7:30 PM". */
  function localWhen(value) {
    const text = String(value ?? '').trim()
    const at = new Date(text)
    if (text.length <= 10 || Number.isNaN(at.getTime())) return text
    return at.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  }

  function blankBucket() {
    return { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 0 }
  }

  function blankRoll(productName) {
    return { productName: productName || '', widthFt: 0, lengthFt: 0, costPerRollWithShipping: 0 }
  }

  function blankEquipment(label) {
    return {
      label: label || '',
      costMode: 'owned',
      leasePricePerHour: 0,
      purchasePrice: 0,
      salvageValue: 0,
      expectedLifeYears: 0,
      annualHoursOfUse: 0,
      maintenanceCostPerHour: 0,
      operatingCostPerHour: 0,
      unitCount: 1,
    }
  }

  function defaultRoles() {
    return [
      { id: 'packer', label: 'Packer operator(s)', headcount: 0, wagePerHour: 0, hoursAdjust: 0 },
      { id: 'scalehouse', label: 'Office / scalehouse staff', headcount: 0, wagePerHour: 0, hoursAdjust: 0 },
      { id: 'loader', label: 'Loader operator(s)', headcount: 0, wagePerHour: 0, hoursAdjust: 0 },
      { id: 'mill', label: 'Mill operator (if any)', headcount: 0, wagePerHour: 0, hoursAdjust: 0 },
    ]
  }

  function silageRoles(roles) {
    const source = Array.isArray(roles) ? roles.map(normalizeRole) : defaultRoles()
    const kept = source.filter((role) => role.id !== 'loader' && role.id !== 'mill')
    if (kept.length) return kept
    return defaultRoles().filter((role) => role.id !== 'loader' && role.id !== 'mill')
  }

  function ensureHmcRoles(roles) {
    const current = Array.isArray(roles) ? roles.map(normalizeRole) : []
    const defaults = defaultRoles()
    const merged = defaults.map((role) => current.find((item) => item.id === role.id) || { ...role })
    const extra = current.filter((role) => !defaults.some((item) => item.id === role.id))
    return merged.concat(extra)
  }

  function defaultHmcPgcil() {
    return {
      defaultTons: 0,
      packing: blankBucket(),
      loaderGrindRoller: blankBucket(),
      electricity: blankBucket(),
      plastic: blankBucket(),
      inoculant: blankBucket(),
      labour: blankBucket(),
      notes: '',
      labourDetail: {
        roles: defaultRoles(),
        hoursPerDay: 12,
        campaignHours: 0,
        hoursBasis: 'per_day',
        estimatedCampaignDays: 0,
        estimatedDailyTons: 0,
        estimatedTotalTons: 0,
        estimatedTotalHours: 0,
        useActualCampaign: true,
      },
      plasticDetail: {
        cover: blankRoll('Black & white bunker cover'),
        oxygenBarrier: blankRoll('Oxygen barrier'),
        oxygenBarrierEnabled: false,
        densityLbPerSqFt: 45,
      },
      packingHp: blankEquipment('Packing tractor / packer'),
      loaderEquipment: blankEquipment('Loader'),
      grindEquipment: blankEquipment('Grinder / roller mill'),
      electricityDetail: {
        mode: 'shore',
        shoreBillPerHour: 0,
        shoreBillPerUnit: 0,
        shoreUnits: 0,
        temporary: blankEquipment('Temporary / generator power'),
      },
      inoculantDetail: {
        productName: '',
        company: '',
        unitLabel: '',
        pricePerUnit: 0,
        tonsCoveredPerUnit: 500,
        waterGallonsPerUnit: 110,
        waterPricePer1000Gallons: 0,
        grindHours: 0,
        gallonsAppliedPerTon: 0,
        doseMode: 'single',
      },
      campaign: {
        firstLoadDate: '',
        lastLoadDate: '',
        actualDeliveredTons: 0,
        actualCampaignDays: 0,
      },
    }
  }

  function normalizeRole(role) {
    const id = String(role?.id || 'role')
    return {
      id,
      label: String(role?.label || 'Staff'),
      headcount: Math.max(0, num(role?.headcount)),
      wagePerHour: Math.max(0, num(role?.wagePerHour)),
      hoursAdjust: num(role?.hoursAdjust),
      custom: Boolean(role?.custom) || id.startsWith('custom-'),
    }
  }

  function newLabourRole(label) {
    return {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      label: String(label || 'New position'),
      headcount: 0,
      wagePerHour: 0,
      hoursAdjust: 0,
      custom: true,
    }
  }

  function normalizeRoll(roll, fallbackName) {
    return {
      productName: String(roll?.productName || fallbackName || ''),
      widthFt: Math.max(0, num(roll?.widthFt)),
      lengthFt: Math.max(0, num(roll?.lengthFt)),
      costPerRollWithShipping: Math.max(0, num(roll?.costPerRollWithShipping)),
    }
  }

  function normalizeEquipment(eq, label) {
    const base = blankEquipment(label)
    const src = eq || {}
    return {
      label: String(src.label || base.label),
      costMode: src.costMode === 'lease' ? 'lease' : 'owned',
      leasePricePerHour: Math.max(0, num(src.leasePricePerHour)),
      purchasePrice: Math.max(0, num(src.purchasePrice)),
      salvageValue: Math.max(0, num(src.salvageValue)),
      expectedLifeYears: Math.max(0, num(src.expectedLifeYears)),
      annualHoursOfUse: Math.max(0, num(src.annualHoursOfUse)),
      maintenanceCostPerHour: Math.max(0, num(src.maintenanceCostPerHour)),
      operatingCostPerHour: Math.max(0, num(src.operatingCostPerHour)),
      unitCount: Math.max(1, Math.round(num(src.unitCount) || 1)),
    }
  }

  function normalizeBucket(bucket) {
    return {
      dollarsPerHour: num(bucket?.dollarsPerHour),
      hours: num(bucket?.hours),
      tons: num(bucket?.tons),
      dollarsPerTon: num(bucket?.dollarsPerTon),
    }
  }

  function normalizeHmc(input) {
    const base = defaultHmcPgcil()
    const src = input || {}
    const hoursBasis = src.labourDetail?.hoursBasis
    const roles = Array.isArray(src.labourDetail?.roles) ? src.labourDetail.roles.map(normalizeRole) : base.labourDetail.roles.map((role) => ({ ...role }))
    const useActual =
      src.labourDetail && Object.prototype.hasOwnProperty.call(src.labourDetail, 'useActualCampaign')
        ? src.labourDetail.useActualCampaign !== false
        : true
    return {
      defaultTons: num(src.defaultTons),
      packing: normalizeBucket(src.packing),
      loaderGrindRoller: normalizeBucket(src.loaderGrindRoller),
      electricity: normalizeBucket(src.electricity),
      plastic: normalizeBucket(src.plastic),
      inoculant: normalizeBucket(src.inoculant),
      labour: normalizeBucket(src.labour),
      notes: String(src.notes || ''),
      labourDetail: {
        roles,
        hoursPerDay: num(src.labourDetail?.hoursPerDay) || base.labourDetail.hoursPerDay,
        campaignHours: num(src.labourDetail?.campaignHours),
        hoursBasis: hoursBasis === 'full_campaign' || hoursBasis === 'total_estimate' ? hoursBasis : 'per_day',
        estimatedCampaignDays: num(src.labourDetail?.estimatedCampaignDays),
        estimatedDailyTons: num(src.labourDetail?.estimatedDailyTons),
        estimatedTotalTons: num(src.labourDetail?.estimatedTotalTons),
        estimatedTotalHours: num(src.labourDetail?.estimatedTotalHours),
        useActualCampaign: useActual,
      },
      plasticDetail: {
        cover: normalizeRoll(src.plasticDetail?.cover ?? base.plasticDetail.cover, base.plasticDetail.cover.productName),
        oxygenBarrier: normalizeRoll(
          src.plasticDetail?.oxygenBarrier ?? base.plasticDetail.oxygenBarrier,
          base.plasticDetail.oxygenBarrier.productName,
        ),
        oxygenBarrierEnabled: Boolean(src.plasticDetail?.oxygenBarrierEnabled),
        densityLbPerSqFt: num(src.plasticDetail?.densityLbPerSqFt) || base.plasticDetail.densityLbPerSqFt,
        coverPartId: String(src.plasticDetail?.coverPartId || ''),
        barrierPartId: String(src.plasticDetail?.barrierPartId || ''),
      },
      packingHp: normalizeEquipment(src.packingHp, base.packingHp.label),
      loaderEquipment: normalizeEquipment(src.loaderEquipment, base.loaderEquipment.label),
      grindEquipment: normalizeEquipment(src.grindEquipment, base.grindEquipment.label),
      electricityDetail: {
        mode: src.electricityDetail?.mode === 'temporary' ? 'temporary' : 'shore',
        shoreBillPerHour: Math.max(0, num(src.electricityDetail?.shoreBillPerHour)),
        shoreBillPerUnit: Math.max(0, num(src.electricityDetail?.shoreBillPerUnit)),
        shoreUnits: Math.max(0, num(src.electricityDetail?.shoreUnits)),
        temporary: normalizeEquipment(src.electricityDetail?.temporary, base.electricityDetail.temporary.label),
      },
      inoculantDetail: {
        productName: String(src.inoculantDetail?.productName || ''),
        company: String(src.inoculantDetail?.company || ''),
        unitLabel: String(src.inoculantDetail?.unitLabel || ''),
        pricePerUnit: Math.max(0, num(src.inoculantDetail?.pricePerUnit)),
        tonsCoveredPerUnit: Math.max(0, num(src.inoculantDetail?.tonsCoveredPerUnit) || base.inoculantDetail.tonsCoveredPerUnit),
        waterGallonsPerUnit: Math.max(0, num(src.inoculantDetail?.waterGallonsPerUnit) || base.inoculantDetail.waterGallonsPerUnit),
        waterPricePer1000Gallons: Math.max(0, num(src.inoculantDetail?.waterPricePer1000Gallons)),
        grindHours: Math.max(0, num(src.inoculantDetail?.grindHours)),
        gallonsAppliedPerTon: Math.max(0, num(src.inoculantDetail?.gallonsAppliedPerTon)),
        doseMode: src.inoculantDetail?.doseMode === 'double' ? 'double' : 'single',
        partId: String(src.inoculantDetail?.partId || ''),
      },
      campaign: {
        firstLoadDate: String(src.campaign?.firstLoadDate || ''),
        lastLoadDate: String(src.campaign?.lastLoadDate || ''),
        actualDeliveredTons: Math.max(0, num(src.campaign?.actualDeliveredTons)),
        actualCampaignDays: Math.max(0, num(src.campaign?.actualCampaignDays)),
      },
    }
  }

  function depreciationPerHour(eq) {
    if (eq.costMode === 'lease') return 0
    const lifeHours = num(eq.expectedLifeYears) * num(eq.annualHoursOfUse)
    if (lifeHours <= 0) return 0
    const basis = Math.max(0, num(eq.purchasePrice)) - Math.max(0, num(eq.salvageValue))
    return Math.max(0, basis) / lifeHours
  }

  function equipmentPerHour(eq) {
    const capital = eq.costMode === 'lease' ? Math.max(0, num(eq.leasePricePerHour)) : depreciationPerHour(eq)
    return (capital + num(eq.maintenanceCostPerHour) + num(eq.operatingCostPerHour)) * Math.max(1, Math.round(num(eq.unitCount) || 1))
  }

  function equipmentPerTon(eq, hours, tons) {
    const perHour = equipmentPerHour(eq)
    if (perHour <= 0) return 0
    return hours > 0 && tons > 0 ? (perHour * hours) / tons : 0
  }

  function manualPerTon(bucket, fallbackTons) {
    const tons = num(bucket.tons) > 0 ? num(bucket.tons) : fallbackTons
    const dollars = num(bucket.dollarsPerHour) * num(bucket.hours)
    return dollars > 0 && tons > 0 ? dollars / tons : num(bucket.dollarsPerTon)
  }

  function rollArea(roll) {
    return Math.max(0, num(roll.widthFt)) * Math.max(0, num(roll.lengthFt))
  }

  function tonsPerRoll(roll, densityLbPerSqFt) {
    const area = rollArea(roll)
    const density = num(densityLbPerSqFt) || 45
    if (area <= 0 || density <= 0) return 0
    return (area * density) / 2000
  }

  function rollPerTon(roll, densityLbPerSqFt) {
    const tons = tonsPerRoll(roll, densityLbPerSqFt)
    const cost = num(roll.costPerRollWithShipping)
    if (tons <= 0 || cost <= 0) return 0
    return cost / tons
  }

  function plasticCost(detail) {
    const density = detail.densityLbPerSqFt || 45
    const coverPerTon = rollPerTon(detail.cover, density)
    const barrierPerTon = detail.oxygenBarrierEnabled ? rollPerTon(detail.oxygenBarrier, density) : 0
    return {
      coverAreaSqFt: rollArea(detail.cover),
      coverTonsPerRoll: tonsPerRoll(detail.cover, density),
      coverPerTon,
      barrierPerTon,
      totalPerTon: coverPerTon + barrierPerTon,
    }
  }

  function doseFactor(detail) {
    return detail.doseMode === 'double' ? 2 : 1
  }

  function inoculantProductPerTon(detail) {
    const price = num(detail.pricePerUnit)
    const covered = num(detail.tonsCoveredPerUnit)
    if (price <= 0 || covered <= 0) return 0
    return (price / covered) * doseFactor(detail)
  }

  function inoculantUnits(detail, tons) {
    const covered = num(detail.tonsCoveredPerUnit)
    const amount = Math.max(0, num(tons))
    if (covered <= 0 || amount <= 0) return 0
    return (amount / covered) * doseFactor(detail)
  }

  function defaultGallonsPerTon(mode) {
    const single = SINGLE_DOSE_GALLONS_PER_MINUTE / GRIND_TONS_PER_MINUTE
    return mode === 'double' ? single * 2 : single
  }

  function inoculantBreakdown(detail, tons) {
    const amount = Math.max(0, num(tons))
    const units = inoculantUnits(detail, amount)
    const waterGallons = units * (num(detail.waterGallonsPerUnit) || 110)
    const productPerTon = inoculantProductPerTon(detail)
    const waterCost = amount <= 0 ? 0 : (waterGallons / 1000) * num(detail.waterPricePer1000Gallons)
    const waterPerTon = amount > 0 && waterCost > 0 ? waterCost / amount : 0
    const gallonsPerTon = num(detail.gallonsAppliedPerTon) > 0 ? num(detail.gallonsAppliedPerTon) : defaultGallonsPerTon(detail.doseMode)
    return {
      productPerTon,
      waterPerTon,
      totalPerTon: productPerTon + waterPerTon,
      units,
      waterGallons,
      waterCost,
      gallonsPerTon,
    }
  }

  function roleHours(role, periodHours) {
    return Math.max(0, periodHours + num(role.hoursAdjust))
  }

  function labourCost(detail, campaign) {
    const actual = campaign || {}
    const useActual =
      detail.useActualCampaign &&
      detail.hoursBasis !== 'total_estimate' &&
      (num(actual.actualCampaignDays) > 0 || num(actual.actualDeliveredTons) > 0)
    let days = useActual && num(actual.actualCampaignDays) > 0 ? num(actual.actualCampaignDays) : num(detail.estimatedCampaignDays)
    let periodHours = 0
    let periodTons = 0
    if (detail.hoursBasis === 'total_estimate') {
      periodHours = num(detail.estimatedTotalHours) || num(detail.campaignHours)
      periodTons = num(detail.estimatedTotalTons)
    } else {
      periodHours = detail.hoursBasis === 'full_campaign' ? num(detail.campaignHours) : num(detail.hoursPerDay) * Math.max(0, days)
      if (useActual && num(actual.actualDeliveredTons) > 0) periodTons = num(actual.actualDeliveredTons)
      else if (num(detail.estimatedTotalTons) > 0) periodTons = num(detail.estimatedTotalTons)
      else if (num(detail.estimatedDailyTons) > 0 && days > 0) periodTons = num(detail.estimatedDailyTons) * days
      else if (num(detail.estimatedDailyTons) > 0 && detail.hoursBasis === 'per_day') {
        periodTons = num(detail.estimatedDailyTons)
        if (periodHours <= 0) periodHours = num(detail.hoursPerDay)
      }
      if (num(detail.estimatedTotalHours) > 0 && !useActual) periodHours = num(detail.estimatedTotalHours)
    }
    const roleCosts = detail.roles.map((role) => {
      const hours = roleHours(role, periodHours)
      return {
        id: role.id,
        label: role.label,
        hours,
        cost: num(role.headcount) * num(role.wagePerHour) * hours,
      }
    })
    const totalLabourCost = roleCosts.reduce((sum, role) => sum + role.cost, 0)
    return {
      periodHours,
      periodTons,
      totalLabourCost,
      labourPerTon: periodTons > 0 && totalLabourCost > 0 ? totalLabourCost / periodTons : 0,
      campaignDays: days,
      source: useActual ? 'actual' : 'estimate',
      roleCosts,
    }
  }

  function electricityCost(detail, hours, tons, fallback) {
    if (detail.mode === 'shore') {
      if (num(detail.shoreUnits) > 0 && num(detail.shoreBillPerUnit) > 0) {
        const total = num(detail.shoreBillPerUnit) * num(detail.shoreUnits)
        return {
          perHour: hours > 0 ? total / hours : 0,
          perTon: tons > 0 ? total / tons : 0,
          totalCost: total,
        }
      }
      const perHour = num(detail.shoreBillPerHour)
      const total = perHour * hours
      return { perHour, perTon: tons > 0 && total > 0 ? total / tons : 0, totalCost: total }
    }
    const perHour = equipmentPerHour(detail.temporary)
    const perTon = equipmentPerTon(detail.temporary, hours, tons)
    if (perTon > 0 || perHour > 0) return { perHour, perTon, totalCost: perHour * hours }
    const fallbackHours = num(fallback?.hours) || hours
    const fallbackTons = num(fallback?.tons) || tons
    if (num(fallback?.dollarsPerHour) > 0 && fallbackHours > 0 && fallbackTons > 0) {
      const total = num(fallback.dollarsPerHour) * fallbackHours
      return { perHour: num(fallback.dollarsPerHour), perTon: total / fallbackTons, totalCost: total }
    }
    return { perHour: 0, perTon: num(fallback?.dollarsPerTon), totalCost: 0 }
  }

  function calculateHmcPgcil(input) {
    const sheet = normalizeHmc(input)
    const labour = labourCost(sheet.labourDetail, sheet.campaign)
    const plastic = plasticCost(sheet.plasticDetail)
    const periodHours = labour.periodHours || sheet.packing.hours || sheet.loaderGrindRoller.hours || 0
    const periodTons = labour.periodTons || sheet.defaultTons || sheet.campaign.actualDeliveredTons || 0
    const packingPerHour = equipmentPerHour(sheet.packingHp)
    const packingFromEquip = equipmentPerTon(sheet.packingHp, periodHours, periodTons)
    const packingPerTon = packingFromEquip > 0 ? packingFromEquip : manualPerTon(sheet.packing, periodTons || sheet.defaultTons)
    const loaderPerHour = equipmentPerHour(sheet.loaderEquipment)
    const loaderPerTon = equipmentPerTon(sheet.loaderEquipment, periodHours, periodTons)
    const grindPerHour = equipmentPerHour(sheet.grindEquipment)
    const grindMillPerTon = equipmentPerTon(sheet.grindEquipment, periodHours, periodTons)
    const grindingFromEquip = loaderPerTon + grindMillPerTon
    const grindingPerTon = grindingFromEquip > 0 ? grindingFromEquip : manualPerTon(sheet.loaderGrindRoller, periodTons || sheet.defaultTons)
    const electricity = electricityCost(sheet.electricityDetail, periodHours, periodTons, sheet.electricity)
    const coverFromRolls = plastic.totalPerTon
    const coveringPerTon = coverFromRolls > 0 ? coverFromRolls : manualPerTon(sheet.plastic, periodTons || sheet.defaultTons)
    const inoculantTons = periodTons || sheet.defaultTons
    const inoculant = inoculantBreakdown(sheet.inoculantDetail, inoculantTons)
    const inoculantPerTon = inoculant.totalPerTon > 0 ? inoculant.totalPerTon : manualPerTon(sheet.inoculant, inoculantTons)
    const labourPerTon = labour.labourPerTon > 0 ? labour.labourPerTon : manualPerTon(sheet.labour, periodTons || sheet.defaultTons)
    return {
      packingPerTon,
      packingPerHour,
      grindingPerTon,
      loaderPerTon,
      grindMillPerTon,
      electricityPerTon: electricity.perTon,
      electricityPerHour: electricity.perHour,
      coveringPerTon,
      inoculantPerTon,
      labourPerTon,
      totalPerTon: packingPerTon + grindingPerTon + electricity.perTon + coveringPerTon + inoculantPerTon + labourPerTon,
      plastic,
      labour,
      inoculant,
      periodHours,
      periodTons,
      depreciationPerHour: depreciationPerHour(sheet.packingHp),
    }
  }

  function defaultSilageProgram() {
    const hmc = defaultHmcPgcil()
    return {
      ...hmc,
      labourDetail: { ...hmc.labourDetail, roles: silageRoles() },
      chopping: { basis: 'adjusted_ton', rate: 0 },
      swathing: { basis: 'acre', rate: 0 },
      merging: { basis: 'acre', rate: 0 },
      choppingInhouse: blankOwnedCost(),
      swathingInhouse: { basis: 'acre', rate: 0 },
      mergingInhouse: { basis: 'acre', rate: 0 },
      supportVehicles: { rate: 0 },
      supportVehiclesInhouse: blankOwnedCost(),
      extras: [],
      trucking: {
        mode: 'adjusted_ton_miles',
        flatPerLoad: 0,
        adjustedTonRate: 0,
        straightTonRate: 0,
        perMile: 0,
      },
      fuelSurcharge: { basis: 'none', rate: 0 },
    }
  }

  function normalizeProgram(input, options) {
    const program = defaultSilageProgram()
    const src = input || {}
    const hmc = normalizeHmc(src)
    Object.assign(program, hmc)
    const keepCrew = Boolean(options && options.keepCrew)
    program.labourDetail.roles = keepCrew ? ensureHmcRoles(hmc.labourDetail.roles) : silageRoles(hmc.labourDetail.roles)
    if (!keepCrew) {
      program.loaderEquipment = blankEquipment('Loader')
      program.grindEquipment = blankEquipment('Grinder / roller mill')
      program.loaderGrindRoller = blankBucket()
    }
    const choppingBases = ['adjusted_ton', 'straight_ton', 'acre']
    program.chopping = fieldService(src.chopping, choppingBases)
    program.swathing = acreService(src.swathing)
    program.merging = acreService(src.merging)
    program.choppingInhouse = inhouseDefault(src.choppingInhouse)
    program.swathingInhouse = acreService(src.swathingInhouse)
    program.mergingInhouse = acreService(src.mergingInhouse)
    program.supportVehicles = { rate: Math.max(0, num(src.supportVehicles?.rate)) }
    program.supportVehiclesInhouse = inhouseDefault(src.supportVehiclesInhouse)
    program.extras = (Array.isArray(src.extras) ? src.extras : []).map(normalizeExtra)
    const truckModes = ['flat_load', 'adjusted_ton_miles', 'straight_ton_miles']
    program.trucking = {
      mode: truckModes.includes(src.trucking?.mode) ? src.trucking.mode : 'adjusted_ton_miles',
      flatPerLoad: num(src.trucking?.flatPerLoad),
      adjustedTonRate: num(src.trucking?.adjustedTonRate),
      straightTonRate: num(src.trucking?.straightTonRate),
      perMile: num(src.trucking?.perMile),
    }
    const fuelBases = ['none', 'percent_trucking', 'adjusted_ton', 'straight_ton', 'mile', 'flat']
    program.fuelSurcharge = {
      basis: fuelBases.includes(src.fuelSurcharge?.basis) ? src.fuelSurcharge.basis : 'none',
      rate: num(src.fuelSurcharge?.rate),
    }
    return program
  }

  const EXTRA_METHODS = [
    'campaign_total',
    'campaign_hours',
    'adjusted_ton',
    'straight_ton',
    'acre',
    'flat_load',
    'adjusted_ton_miles',
    'straight_ton_miles',
    'mile',
    'percent_trucking',
  ]

  function fieldService(src, bases) {
    return {
      basis: bases.includes(src?.basis) ? src.basis : 'adjusted_ton',
      rate: num(src?.rate),
    }
  }

  /**
   * Swathing and merging are paid by the acre. A rate saved per ton before that rule keeps
   * its basis, because the same number per acre would be a different amount of money.
   */
  function acreService(src) {
    const rate = num(src?.rate)
    if (!(rate > 0)) return { basis: 'acre', rate }
    return fieldService(src, ['adjusted_ton', 'straight_ton', 'acre'])
  }

  /** A swathing or merging rate still saved per ton, waiting for its $ / acre rate. */
  function needsAcreRate(service) {
    return acreService(service).basis !== 'acre'
  }

  function blankOwnedCost() {
    return {
      costMode: 'owned',
      basis: 'adjusted_ton',
      rate: 0,
      purchasePrice: 0,
      salvageValue: 0,
      expectedLifeYears: 0,
      annualHoursOfUse: 0,
      hours: 0,
      unitCount: 1,
    }
  }

  function normalizeOwnedCost(src) {
    const row = src || {}
    const perTon = row.costMode === 'adjusted_ton' || (row.costMode !== 'owned' && num(row.rate) > 0)
    return {
      costMode: perTon ? 'adjusted_ton' : 'owned',
      basis: 'adjusted_ton',
      rate: Math.max(0, num(row.rate)),
      purchasePrice: Math.max(0, num(row.purchasePrice)),
      salvageValue: Math.max(0, num(row.salvageValue)),
      expectedLifeYears: Math.max(0, num(row.expectedLifeYears)),
      annualHoursOfUse: Math.max(0, num(row.annualHoursOfUse)),
      hours: Math.max(0, num(row.hours)),
      unitCount: Math.max(1, Math.round(num(row.unitCount) || 1)),
    }
  }

  /**
   * Commodity programs saved every in-house cost as per ton before anyone entered one.
   * One with no numbers in it is that old default, not a choice.
   */
  function inhouseDefault(src) {
    const row = normalizeOwnedCost(src)
    const untouched = !(row.rate > 0) && !(row.purchasePrice > 0) && !(row.hours > 0)
    return untouched ? { ...row, costMode: 'owned' } : row
  }

  function ownedCampaignCost(config) {
    const row = normalizeOwnedCost(config)
    const perHour = depreciationPerHour({
      costMode: 'owned',
      purchasePrice: row.purchasePrice,
      salvageValue: row.salvageValue,
      expectedLifeYears: row.expectedLifeYears,
      annualHoursOfUse: row.annualHoursOfUse,
    })
    return money(perHour * row.unitCount * row.hours)
  }

  function normalizeExtra(row, index) {
    const source = row || {}
    return {
      id: String(source.id || `extra-${index}`),
      name: String(source.name || '').trim(),
      method: EXTRA_METHODS.includes(source.method) ? source.method : 'adjusted_ton',
      rate: num(source.rate),
      perMile: num(source.perMile),
      hours: Math.max(0, num(source.hours)),
    }
  }

  /** The whole harvest's cost of an "Other" piece, or null when the piece is priced load by load. */
  function extraCampaignCost(row) {
    if (row?.method === 'campaign_total') return money(num(row.rate))
    if (row?.method === 'campaign_hours') return money(num(row.hours) * num(row.rate))
    return null
  }

  function choppingCost(config, metrics) {
    if (config.basis === 'straight_ton') return money(num(metrics.straightTons) * num(config.rate))
    if (config.basis === 'acre') return money(num(metrics.acres) * num(config.rate))
    return money(num(metrics.chopTons ?? metrics.adjustedTons) * num(config.rate))
  }

  function truckingCost(config, metrics) {
    const miles = num(metrics.miles)
    if (config.mode === 'adjusted_ton_miles') {
      return money(num(metrics.haulTons ?? metrics.adjustedTons) * num(config.adjustedTonRate) + miles * num(config.perMile))
    }
    if (config.mode === 'straight_ton_miles') {
      return money(num(metrics.straightTons) * num(config.straightTonRate) + miles * num(config.perMile))
    }
    return money(config.flatPerLoad)
  }

  function extraCost(row, metrics, trucking) {
    const tons = metrics || {}
    // One load cannot know its share of a harvest cost. The harvest spreads it afterwards.
    if (extraCampaignCost(row) != null) return 0
    if (row.method === 'straight_ton') return money(num(tons.straightTons) * num(row.rate))
    if (row.method === 'acre') return money(num(tons.acres) * num(row.rate))
    if (row.method === 'flat_load') return money(row.rate)
    if (row.method === 'mile') return money(num(tons.miles) * num(row.rate))
    if (row.method === 'percent_trucking') return money((num(trucking) * num(row.rate)) / 100)
    if (row.method === 'adjusted_ton_miles') return money(num(tons.adjustedTons) * num(row.rate) + num(tons.miles) * num(row.perMile))
    if (row.method === 'straight_ton_miles') return money(num(tons.straightTons) * num(row.rate) + num(tons.miles) * num(row.perMile))
    return money(num(tons.adjustedTons) * num(row.rate))
  }

  function fuelCost(config, metrics, trucking) {
    if (config.basis === 'percent_trucking') return money((num(trucking) * num(config.rate)) / 100)
    if (config.basis === 'adjusted_ton') return money(num(metrics.haulTons ?? metrics.adjustedTons) * num(config.rate))
    if (config.basis === 'straight_ton') return money(num(metrics.straightTons) * num(config.rate))
    if (config.basis === 'mile') return money(num(metrics.miles) * num(config.rate))
    if (config.basis === 'flat') return money(config.rate)
    return 0
  }

  /**
   * `metrics.haulTons` and `metrics.chopTons` are the tons the trucker and the
   * chopper are paid on. Without them both are paid on the grower's tons.
   */
  function calculateSilagePgcil(metrics, program) {
    const config = normalizeProgram(program)
    config.electricity = { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 0 }
    config.electricityDetail = {
      mode: 'shore',
      shoreBillPerHour: 0,
      shoreBillPerUnit: 0,
      shoreUnits: 0,
      temporary: {
        label: '',
        costMode: 'owned',
        leasePricePerHour: 0,
        purchasePrice: 0,
        salvageValue: 0,
        expectedLifeYears: 0,
        annualHoursOfUse: 0,
        maintenanceCostPerHour: 0,
        operatingCostPerHour: 0,
        unitCount: 1,
      },
    }
    const hmc = calculateHmcPgcil(config)
    const adjusted = num(metrics?.adjustedTons)
    const packing = money(adjusted * hmc.packingPerTon)
    const cover = money(adjusted * hmc.coveringPerTon)
    const inoculant = money(adjusted * hmc.inoculantPerTon)
    const labour = money(adjusted * hmc.labourPerTon)
    const chopping = choppingCost(config.chopping, metrics || {})
    const swathing = choppingCost(config.swathing, metrics || {})
    const merging = choppingCost(config.merging, metrics || {})
    const supportVehicles = money(config.supportVehicles?.rate)
    const trucking = truckingCost(config.trucking, metrics || {})
    const fuelSurcharge = fuelCost(config.fuelSurcharge, metrics || {}, trucking)
    const extras = (config.extras || []).map((row) => ({
      id: row.id,
      name: row.name || 'Other',
      method: row.method,
      amount: extraCost(row, metrics || {}, trucking),
    }))
    const other = money(extras.reduce((sum, row) => sum + row.amount, 0))
    return {
      packing,
      chopping,
      swathing,
      merging,
      supportVehicles,
      supportVehiclesInhouse: 0,
      trucking,
      cover,
      inoculant,
      labour,
      fuelSurcharge,
      extras,
      other,
      total: money(packing + chopping + swathing + merging + supportVehicles + trucking + cover + inoculant + labour + fuelSurcharge + other),
      rates: hmc,
    }
  }

  function contractRule(profileId) {
    return CONTRACTS[String(profileId || '').trim()] || null
  }

  // Standing contracts restate wet tons at 30% DM. Dry-hay contracts are priced
  // per ton of hay at 12% moisture, so pay tons are restated at 88% DM.
  function payTonsFor(wetTons, dryMatterPct, profileId, targetDmPct) {
    const wet = num(wetTons)
    const dm = num(dryMatterPct)
    const rule = contractRule(profileId)
    if (!(wet > 0) || !(dm > 0) || !rule) return null
    const target = num(targetDmPct) > 0 ? num(targetDmPct) : rule.payTargetDmPct
    return wet * (dm / target)
  }

  /** Tons at the truckers' and choppers' own moisture, or null when they are paid on the grower's tons. */
  function haulTonsFor(wetTons, dryMatterPct, profileId) {
    const target = contractRule(profileId)?.haulTargetDmPct
    return target ? payTonsFor(wetTons, dryMatterPct, profileId, target) : null
  }

  /** How many haul tons one grower pay ton is: 88 / 70 on haylage and small grains, else 1. */
  function haulTonsPerPayTon(profileId, payTargetDmPct) {
    const rule = contractRule(profileId)
    if (!rule || !rule.haulTargetDmPct) return 1
    return (num(payTargetDmPct) > 0 ? num(payTargetDmPct) : rule.payTargetDmPct) / rule.haulTargetDmPct
  }

  function moistureStop(profileId, moisturePct) {
    const rule = contractRule(profileId)
    if (!rule) return { status: 'unknown', overCap: false, maxMoisturePct: null }
    if (moisturePct == null || !Number.isFinite(Number(moisturePct))) {
      return { status: 'missing', overCap: false, maxMoisturePct: rule.maxMoisturePct }
    }
    if (Number(moisturePct) > rule.maxMoisturePct) {
      return { status: 'refused', overCap: true, maxMoisturePct: rule.maxMoisturePct }
    }
    return { status: 'accepted', overCap: false, maxMoisturePct: rule.maxMoisturePct }
  }

  function namesMatch(left, right) {
    const norm = (value) =>
      String(value || '')
        .toUpperCase()
        .replace(/&/g, ' AND ')
        .replace(/[^A-Z0-9]+/g, ' ')
        .trim()
    const a = norm(left)
    const b = norm(right)
    if (!a || !b) return false
    if (a === b) return true
    const tokens = (value) => value.split(' ').filter((token) => token.length >= 2)
    const leftTokens = tokens(a)
    const rightTokens = tokens(b)
    if (!leftTokens.length || !rightTokens.length) return false
    const smaller = leftTokens.length <= rightTokens.length ? leftTokens : rightTokens
    const larger = smaller === leftTokens ? rightTokens : leftTokens
    return smaller.every((token) => larger.includes(token))
  }

  function matchField(fields, customer, year) {
    let hits = (fields || []).filter((field) => field && field.active !== false && namesMatch(field.name, customer))
    if (year) {
      const sameYear = hits.filter((field) => String(field.year || '') === String(year))
      if (sameYear.length) hits = sameYear
    }
    if (hits.length > 1) {
      const count = (field) =>
        String(field?.name || '')
          .toUpperCase()
          .replace(/&/g, ' AND ')
          .replace(/[^A-Z0-9]+/g, ' ')
          .trim()
          .split(/\s+/)
          .filter((token) => token.length >= 2 || /\d/.test(token)).length
      const best = Math.max(...hits.map(count))
      hits = hits.filter((field) => count(field) === best)
    }
    return hits.length === 1 ? hits[0] : null
  }

  function mileageForLoad(load, fields, year) {
    const field = matchField(fields, load?.customer, year)
    if (!field) return { miles: null, source: 'unmapped', field: null }
    if (field.milesManual !== '' && field.milesManual != null && Number.isFinite(Number(field.milesManual))) {
      return { miles: Number(field.milesManual), source: 'manual', field }
    }
    if (field.routeMiles != null && Number.isFinite(Number(field.routeMiles))) {
      return { miles: Number(field.routeMiles), source: 'route', field }
    }
    return { miles: null, source: 'unset', field }
  }

  function acreShares(lines, fields, yearOf) {
    const groups = new Map()
    for (const line of lines || []) {
      const year = yearOf ? yearOf(line) : ''
      const field = matchField(fields, line.customer, year)
      const key = field ? field.id : ''
      if (!groups.has(key)) groups.set(key, { field, lines: [] })
      groups.get(key).lines.push(line)
    }
    const shares = new Map()
    for (const group of groups.values()) {
      const acres = num(group.field?.acres)
      const tons = group.lines.reduce((sum, line) => sum + num(line.payTons), 0)
      group.lines.forEach((line, index) => {
        if (!(acres > 0)) {
          shares.set(line.ticketNumber, 0)
          return
        }
        const share = tons > 0 ? acres * (num(line.payTons) / tons) : acres / group.lines.length
        shares.set(line.ticketNumber, share)
        void index
      })
    }
    return shares
  }

  function parseScoutingTable(text) {
    const rows = String(text || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (!rows.length) return []
    const split = (line) => (line.includes('\t') ? line.split('\t') : line.split(','))
    const header = split(rows[0]).map((cell) => cell.trim().toLowerCase())
    const headered = header.some((cell) => /lat|name|field|acre|long/.test(cell))
    const columns = headered ? header : ['name', 'acres', 'lat', 'lng', 'year']
    const indexOf = (names) => columns.findIndex((column) => names.includes(column.replace(/\s+/g, '')))
    const nameAt = indexOf(['name', 'field', 'customer', 'fieldname'])
    const acresAt = indexOf(['acres', 'acre', 'size'])
    const latAt = indexOf(['lat', 'latitude'])
    const lngAt = indexOf(['lng', 'lon', 'long', 'longitude'])
    const yearAt = indexOf(['year', 'harvestyear'])
    const pileAt = indexOf(['pile', 'pilescale', 'destination'])
    return rows.slice(headered ? 1 : 0).map((line) => {
      const cells = split(line).map((cell) => cell.trim())
      return {
        name: cells[nameAt] || '',
        acres: num(cells[acresAt]),
        lat: cells[latAt] === '' || cells[latAt] == null ? null : num(cells[latAt]),
        lng: cells[lngAt] === '' || cells[lngAt] == null ? null : num(cells[lngAt]),
        year: cells[yearAt] || '',
        pileName: cells[pileAt] || '',
      }
    }).filter((row) => row.name)
  }

  function osrmRouteUrl(from, to) {
    return `https://router.project-osrm.org/route/v1/driving/${Number(from.lng)},${Number(from.lat)};${Number(to.lng)},${Number(to.lat)}?overview=false`
  }

  function milesFromOsrm(payload) {
    const meters = payload?.routes?.[0]?.distance
    if (!(Number(meters) > 0)) return null
    return Math.round((Number(meters) / 1609.344) * 100) / 100
  }

  function straightLineMiles(from, to) {
    const radius = 3958.7613
    const rad = (degrees) => (degrees * Math.PI) / 180
    const dLat = rad(num(to.lat) - num(from.lat))
    const dLng = rad(num(to.lng) - num(from.lng))
    const lat1 = rad(num(from.lat))
    const lat2 = rad(num(to.lat))
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
    return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)))
  }

  function rematchLoads(loads, samples, excludedIds) {
    const excluded = new Set((excludedIds || []).map((id) => String(id)))
    return (loads || []).map((load) => {
      const pool = (samples || []).filter((sample) => {
        if (!sample || sample.customer !== load.customer || !sample.sampledAt) return false
        if (excluded.has(String(sample.sampleId || ''))) return false
        if (sample.labNumber && excluded.has(String(sample.labNumber))) return false
        return true
      })
      const target = Date.parse(load.arrivedAt)
      let best = null
      let bestDist = Infinity
      for (const sample of pool) {
        const at = Date.parse(sample.sampledAt)
        if (!Number.isFinite(at) || !Number.isFinite(target)) continue
        const dist = Math.abs(at - target)
        if (dist < bestDist) {
          bestDist = dist
          best = sample
        }
      }
      return {
        load,
        sample: best,
        gapMinutes: best ? Math.round(bestDist / 60000) : null,
      }
    })
  }

  function newPartId(kind) {
    return `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  }

  function normalizeCoverPart(part) {
    return {
      id: String(part?.id || ''),
      productName: String(part?.productName || '').trim(),
      widthFt: Math.max(0, num(part?.widthFt)),
      lengthFt: Math.max(0, num(part?.lengthFt)),
      costPerRollWithShipping: Math.max(0, num(part?.costPerRollWithShipping)),
    }
  }

  function normalizeInoculantPart(part) {
    return {
      id: String(part?.id || ''),
      company: String(part?.company || '').trim(),
      productName: String(part?.productName || '').trim(),
      unitLabel: String(part?.unitLabel || '').trim(),
      pricePerUnit: Math.max(0, num(part?.pricePerUnit)),
      tonsCoveredPerUnit: Math.max(0, num(part?.tonsCoveredPerUnit)),
      waterGallonsPerUnit: Math.max(0, num(part?.waterGallonsPerUnit)),
      waterPricePer1000Gallons: Math.max(0, num(part?.waterPricePer1000Gallons)),
      doseMode: part?.doseMode === 'double' ? 'double' : 'single',
    }
  }

  function normalizeParts(input) {
    const src = input || {}
    const covers = (Array.isArray(src.covers) ? src.covers : []).map(normalizeCoverPart)
    const barriers = (Array.isArray(src.barriers) ? src.barriers : []).map(normalizeCoverPart)
    const inoculants = (Array.isArray(src.inoculants) ? src.inoculants : []).map(normalizeInoculantPart)
    for (const part of covers.concat(barriers, inoculants)) {
      if (!part.id) part.id = newPartId('part')
    }
    return { covers, barriers, inoculants }
  }

  function partListName(kind) {
    if (kind === 'cover') return 'covers'
    if (kind === 'barrier') return 'barriers'
    if (kind === 'inoculant') return 'inoculants'
    return ''
  }

  function partMatchKey(kind, part) {
    const name = String(part?.productName || '').trim().toLowerCase()
    if (kind === 'inoculant') {
      const company = String(part?.company || '').trim().toLowerCase()
      if (!company && !name) return ''
      return `${company}|${name}`
    }
    return name
  }

  function partLabel(kind, part) {
    if (kind === 'inoculant') {
      const company = String(part?.company || '').trim()
      const model = String(part?.productName || '').trim()
      if (company && model) return `${company} — ${model}`
      return company || model || 'Untitled inoculant'
    }
    const name = String(part?.productName || '').trim()
    if (name) return name
    return kind === 'barrier' ? 'Untitled oxygen barrier' : 'Untitled bunker cover'
  }

  function findPart(catalog, kind, id) {
    const listName = partListName(kind)
    if (!listName || !id) return null
    const parts = normalizeParts(catalog)
    return parts[listName].find((item) => item.id === id) || null
  }

  function savePart(catalog, kind, draft) {
    const parts = normalizeParts(catalog)
    const listName = partListName(kind)
    if (!listName) return { parts, part: null }
    const incoming = kind === 'inoculant' ? normalizeInoculantPart(draft) : normalizeCoverPart(draft)
    const list = parts[listName]
    const key = partMatchKey(kind, incoming)
    let index = key ? list.findIndex((item) => partMatchKey(kind, item) === key) : -1
    if (index < 0 && incoming.id) {
      const byId = list.findIndex((item) => item.id === incoming.id)
      if (byId >= 0 && partMatchKey(kind, list[byId]) === key) index = byId
    }
    if (index >= 0) {
      incoming.id = list[index].id || incoming.id || newPartId(kind)
      list[index] = incoming
    } else {
      incoming.id = newPartId(kind)
      list.push(incoming)
    }
    return { parts, part: incoming }
  }

  function applyPart(program, kind, part) {
    if (!program || !part) return program
    if (kind === 'cover' || kind === 'barrier') {
      if (!program.plasticDetail) program.plasticDetail = {}
      const roll = {
        productName: part.productName || '',
        widthFt: num(part.widthFt),
        lengthFt: num(part.lengthFt),
        costPerRollWithShipping: num(part.costPerRollWithShipping),
      }
      if (kind === 'cover') {
        program.plasticDetail.cover = roll
        program.plasticDetail.coverPartId = part.id
      } else {
        program.plasticDetail.oxygenBarrier = roll
        program.plasticDetail.barrierPartId = part.id
        program.plasticDetail.oxygenBarrierEnabled = true
      }
      return program
    }
    if (kind === 'inoculant') {
      if (!program.inoculantDetail) program.inoculantDetail = {}
      program.inoculantDetail.productName = part.productName || ''
      program.inoculantDetail.company = part.company || ''
      program.inoculantDetail.unitLabel = part.unitLabel || ''
      program.inoculantDetail.pricePerUnit = num(part.pricePerUnit)
      program.inoculantDetail.tonsCoveredPerUnit = num(part.tonsCoveredPerUnit)
      program.inoculantDetail.waterGallonsPerUnit = num(part.waterGallonsPerUnit)
      program.inoculantDetail.waterPricePer1000Gallons = num(part.waterPricePer1000Gallons)
      program.inoculantDetail.doseMode = part.doseMode === 'double' ? 'double' : 'single'
      program.inoculantDetail.partId = part.id
    }
    return program
  }

  function clearPartLink(program, kind) {
    if (!program) return program
    if (kind === 'cover' && program.plasticDetail) program.plasticDetail.coverPartId = ''
    if (kind === 'barrier' && program.plasticDetail) program.plasticDetail.barrierPartId = ''
    if (kind === 'inoculant' && program.inoculantDetail) program.inoculantDetail.partId = ''
    return program
  }

  function campaignFromLines(lines) {
    const dates = (lines || [])
      .map((line) => localDay(line.arrivedAt || ''))
      .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
      .sort()
    let days = 0
    if (dates.length) {
      const start = Date.parse(`${dates[0]}T12:00:00`)
      const end = Date.parse(`${dates[dates.length - 1]}T12:00:00`)
      days = Math.floor(Math.abs(end - start) / 86400000) + 1
    }
    const tons = (lines || []).reduce((sum, line) => sum + num(line.payTons), 0)
    return {
      firstLoadDate: dates[0] || '',
      lastLoadDate: dates[dates.length - 1] || '',
      actualDeliveredTons: tons,
      actualCampaignDays: days,
    }
  }

  return {
    CONTRACTS,
    num,
    money,
    defaultHmcPgcil,
    normalizeHmc,
    depreciationPerHour,
    acreService,
    needsAcreRate,
    extraCampaignCost,
    blankOwnedCost,
    normalizeOwnedCost,
    ownedCampaignCost,
    equipmentPerHour,
    equipmentPerTon,
    plasticCost,
    inoculantBreakdown,
    defaultGallonsPerTon,
    labourCost,
    calculateHmcPgcil,
    defaultSilageProgram,
    normalizeProgram,
    calculateSilagePgcil,
    EXTRA_METHODS,
    extraCost,
    contractRule,
    payTonsFor,
    haulTonsFor,
    haulTonsPerPayTon,
    moistureStop,
    namesMatch,
    matchField,
    mileageForLoad,
    acreShares,
    parseScoutingTable,
    osrmRouteUrl,
    milesFromOsrm,
    straightLineMiles,
    rematchLoads,
    campaignFromLines,
    localDay,
    localWhen,
    silageRoles,
    ensureHmcRoles,
    newLabourRole,
    normalizeParts,
    partLabel,
    findPart,
    savePart,
    applyPart,
    clearPartLink,
  }
})()

if (typeof module !== 'undefined' && module.exports) module.exports = HmcFiguring
if (typeof window !== 'undefined') window.HmcFiguring = HmcFiguring
