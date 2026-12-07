// MongoDB uses a PARTIAL index (one declared with partialFilterExpression: { field: { $type: 'string' } }) only when the query
// itself says the value is a string. A plain { field: value } looks the same but silently reads the whole collection.
// stringEq(value) gives the same result as plain equality, but lets the partial index be used:
//     Model.findOne({ razorpayPaymentId: stringEq(id) })
const stringEq = (value) => ({ $eq: value, $type: 'string' });

module.exports = { stringEq };
