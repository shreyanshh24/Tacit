module.exports = (subtotal, member = false) => member || subtotal >= 50 ? 0 : 5;
