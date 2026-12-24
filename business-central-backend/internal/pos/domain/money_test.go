package domain

import "testing"

func TestApportionAddsUpAndStaysWithinWeights(t *testing.T) {
	for _, row := range []struct {
		total   float64
		weights []float64
	}{
		{0.05, []float64{0.33, 0.33, 0.34}},
		{10, []float64{3, 97}},
		{1.67, []float64{11.11, 11.11, 11.12}},
		{100, []float64{3, 97}},
		{0, []float64{5}},
		{0.01, []float64{1, 0, 1}},
	} {
		sum := 0.0
		for index, share := range Apportion(row.total, row.weights) {
			if share < 0 || share > row.weights[index]+0.005 {
				t.Fatalf("%+v: share %d is %v", row, index, share)
			}
			sum = Money(sum + share)
		}
		if sum != row.total {
			t.Fatalf("%+v: shares add up to %v", row, sum)
		}
	}
	if shares := Apportion(5, []float64{0, 0}); shares[0] != 0 || shares[1] != 0 {
		t.Fatalf("zero weights received %v", shares)
	}
}
