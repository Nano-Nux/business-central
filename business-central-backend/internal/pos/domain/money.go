package domain

import "math"

// Money rounds an amount to whole cents.
func Money(value float64) float64 { return math.Round(value*100) / 100 }

// Apportion splits total over weights in whole cents. Rounding the running sum
// keeps every share within its weight and makes the shares add up to total.
func Apportion(total float64, weights []float64) []float64 {
	shares := make([]float64, len(weights))
	sum := 0.0
	for _, weight := range weights {
		sum += weight
	}
	if sum <= 0 {
		return shares
	}
	running, previous := 0.0, 0.0
	for index, weight := range weights {
		running += weight
		current := Money(total * running / sum)
		shares[index] = Money(current - previous)
		previous = current
	}
	return shares
}
