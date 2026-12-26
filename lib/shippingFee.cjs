// Test fixture for the PR Quality agent. Amounts are in whole dollars.
module.exports = function shippingFee(amount, member) {
  return member || amount >= 50 ? 0 : 5;
};
