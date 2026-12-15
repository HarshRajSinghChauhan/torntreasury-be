/**
 * Fallback property type names and helper for resolving Torn property IDs.
 * Live definitions from Torn API (`torn/?selections=properties`) are cached in
 * `torn_property_catalog` and override/extend this fallback map.
 */
const FALLBACK_PROPERTY_NAMES = {
  13: 'Private Island'
};

function resolvePropertyName(propertyType, catalogMap = null, explicitName = null) {
  if (explicitName && typeof explicitName === 'string' && explicitName.trim()) {
    return explicitName.trim();
  }
  const typeId = parseInt(propertyType, 10);
  if (!isNaN(typeId) && typeId > 0) {
    if (catalogMap && catalogMap[typeId]?.name) {
      return catalogMap[typeId].name;
    }
    if (FALLBACK_PROPERTY_NAMES[typeId]) {
      return FALLBACK_PROPERTY_NAMES[typeId];
    }
    return `Property #${typeId}`;
  }
  return 'Unknown Property';
}

module.exports = {
  FALLBACK_PROPERTY_NAMES,
  resolvePropertyName
};
